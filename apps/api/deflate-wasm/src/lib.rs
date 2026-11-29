//! EmuCat's Deflate index engine (decision 0063), compiled to `wasm32-unknown-unknown` and run by the API in bounded
//! worker threads.
//!
//! A ZIP entry compressed with Deflate (method 8) has no random access: a byte can only be decoded after everything
//! before it. This module implements the zlib `zran` technique on zlib-rs so that the API can read such an entry at
//! any offset after one sequential pass:
//!
//! * **Build** (`dz_build_*`): one pass over the raw Deflate stream with `inflate(Z_BLOCK)`, which returns at every
//!   block boundary. At a boundary that is not after the final block, the exact bit position is known:
//!   `total_in * 8 - (data_type & 63)` (zlib-rs keeps up to 63 bits buffered). A checkpoint records that bit
//!   position, the uncompressed offset and the last 32 KiB of output, the window that back-references of the next
//!   blocks may reach into. A checkpoint is recorded at the first boundary at least `span` output bytes after the
//!   previous one. The CRC-32 of the whole output and 64-bit totals are kept: `z_stream`'s own totals are 32-bit
//!   on wasm32 and wrap at 4 GiB.
//! * **Extract** (`dz_extract_*`): `inflateReset`, `inflatePrime` with the unused high bits of the boundary byte,
//!   `inflateSetDictionary` with the window, then ordinary inflation from the next byte.
//!
//! The module imports exactly its linear memory, which the host creates with a fixed maximum, and nothing else: no
//! clock, no filesystem, no callback. The host pushes compressed bytes in and copies results out, so the module can
//! never ask for anything and never wait. It holds one stream at a time (one slot, filled by a `begin` and emptied by
//! `dz_end`), and the windows of new checkpoints only until the host has copied them out after each call. One call
//! produces at most `FEED_OUTPUT_BUDGET` (plus one scratch buffer) of output, so that the host can account for every
//! call's work, check its limits and observe cancellation between calls.
//!
//! Every return value is a status: `0` more input needed (all of it was used), `1` end of stream, `2` stopped at the
//! output budget with input left (call again with the rest), or a negative error. Errors never panic: a malformed
//! stream is `ERR_DATA`; bytes after the final block are `ERR_TRAILING`.

use libz_rs_sys::{
    crc32, inflate, inflateEnd, inflateInit2_, inflatePrime, inflateReset, inflateSetDictionary,
    z_stream, zlibVersion, Z_BLOCK, Z_BUF_ERROR, Z_MEM_ERROR, Z_NO_FLUSH, Z_OK, Z_STREAM_END,
};
use std::alloc::{alloc, dealloc, Layout};
use std::cell::RefCell;

const ABI_VERSION: u32 = 1;
/// The Deflate window: the farthest a back-reference reaches.
const WINDOW: usize = 32 * 1024;
/// Output of one `inflate` call during a build. It is not kept: only the CRC and the window ring see it.
const SCRATCH: usize = 256 * 1024;
/// Output one build call may produce before it returns `MORE`, so that each call is bounded work.
const FEED_OUTPUT_BUDGET: u64 = 4 * 1024 * 1024;
/// The smallest checkpoint spacing accepted, so that the windows held between two host drains stay bounded.
const MIN_SPAN: u64 = 32 * 1024;
/// Boundaries without progress in a row before the stream is taken to be stuck (a decoder defect, never data).
const MAX_STALLS: u32 = 4;

const OK: i32 = 0;
const END: i32 = 1;
const MORE: i32 = 2;
const ERR_DATA: i32 = -1;
const ERR_TRAILING: i32 = -2;
const ERR_MEMORY: i32 = -3;
const ERR_STATE: i32 = -4;
const ERR_ARGUMENT: i32 = -5;
const ERR_INTERNAL: i32 = -6;

/// One raw-Deflate inflate stream with 64-bit totals.
struct Stream {
    z: Box<z_stream>,
    total_in: u64,
    total_out: u64,
    ended: bool,
}

impl Stream {
    fn new() -> Result<Self, i32> {
        let mut z = Box::new(z_stream::default());
        // SAFETY: `z` is a valid, zero-initialized stream owned by this function; -15 selects raw Deflate with a
        // 32 KiB window. The version string and size come from the library itself.
        let rc = unsafe {
            inflateInit2_(&mut *z, -15, zlibVersion(), core::mem::size_of::<z_stream>() as i32)
        };
        match rc {
            Z_OK => Ok(Self { z, total_in: 0, total_out: 0, ended: false }),
            Z_MEM_ERROR => Err(ERR_MEMORY),
            _ => Err(ERR_INTERNAL),
        }
    }

    /// One `inflate` call over the input and output already set on the stream. Returns the zlib status and what this
    /// call consumed and produced, accumulated into the 64-bit totals.
    fn step(&mut self, flush: i32) -> (i32, u64, u64) {
        let (before_in, before_out) = (self.z.total_in, self.z.total_out);
        // SAFETY: next_in/avail_in and next_out/avail_out were set by the caller to valid regions of this module's
        // memory that stay alive for the call.
        let rc = unsafe { inflate(&mut *self.z, flush) };
        // The library's totals are c_ulong (32 bits here) and wrap; one call moves them by less than 4 GiB.
        let consumed = self.z.total_in.wrapping_sub(before_in) as u32 as u64;
        let produced = self.z.total_out.wrapping_sub(before_out) as u32 as u64;
        self.total_in += consumed;
        self.total_out += produced;
        if rc == Z_STREAM_END {
            self.ended = true;
        }
        (rc, consumed, produced)
    }

    /// Bits of input not yet used by the decoder: `data_type & 63`.
    fn unused_bits(&self) -> u64 {
        (self.z.data_type & 63) as u64
    }

    /// The exact bit position the decoder has reached in the input.
    fn bit_position(&self) -> Option<u64> {
        self.total_in.checked_mul(8)?.checked_sub(self.unused_bits())
    }
}

impl Drop for Stream {
    fn drop(&mut self) {
        // SAFETY: the stream was initialized by inflateInit2_ and is ended exactly once, here.
        unsafe {
            inflateEnd(&mut *self.z);
        }
    }
}

struct Point {
    bit: u64,
    out: u64,
    window: Vec<u8>,
}

struct Build {
    stream: Stream,
    ring: Vec<u8>,
    ring_pos: usize,
    ring_have: usize,
    crc: u32,
    span: u64,
    last_point_out: u64,
    pending: Vec<Point>,
    boundaries: u64,
    previous_boundary_out: u64,
    previous_boundary_bit: u64,
    max_boundary_gap: u64,
    scratch: Vec<u8>,
    consumed: u64,
    produced: u64,
    /// The bit just after the final block, once the stream has ended.
    end_bit: u64,
}

impl Build {
    fn push_output(&mut self, data: &[u8]) {
        // SAFETY: `data` is a valid slice; its length is at most SCRATCH, well within u32.
        self.crc = unsafe { crc32(self.crc as _, data.as_ptr(), data.len() as u32) as u32 };
        let tail = if data.len() >= WINDOW { &data[data.len() - WINDOW..] } else { data };
        let first = (WINDOW - self.ring_pos).min(tail.len());
        self.ring[self.ring_pos..self.ring_pos + first].copy_from_slice(&tail[..first]);
        let rest = tail.len() - first;
        self.ring[..rest].copy_from_slice(&tail[first..]);
        self.ring_pos = (self.ring_pos + tail.len()) % WINDOW;
        self.ring_have = (self.ring_have + tail.len()).min(WINDOW);
    }

    /// The last `min(WINDOW, total_out)` bytes of output, oldest first.
    fn window(&self) -> Vec<u8> {
        let mut window = Vec::with_capacity(self.ring_have);
        if self.ring_have < WINDOW {
            // Filled from 0 and not yet wrapped.
            window.extend_from_slice(&self.ring[self.ring_pos - self.ring_have..self.ring_pos]);
        } else {
            window.extend_from_slice(&self.ring[self.ring_pos..]);
            window.extend_from_slice(&self.ring[..self.ring_pos]);
        }
        window
    }

    /// Called after every inflate step that may have stopped at a block boundary.
    fn boundary(&mut self) -> Result<(), i32> {
        let data_type = self.stream.z.data_type;
        if data_type & 128 == 0 || data_type & 64 != 0 {
            return Ok(());
        }
        let bit = self.stream.bit_position().ok_or(ERR_INTERNAL)?;
        let out = self.stream.total_out;
        if bit == self.previous_boundary_bit && self.boundaries > 0 {
            return Ok(()); // the same boundary, reported again
        }
        if bit == 0 && out == 0 {
            return Ok(()); // the start of the stream: the host's implicit first checkpoint
        }
        let gap = out - self.previous_boundary_out;
        self.max_boundary_gap = self.max_boundary_gap.max(gap);
        self.previous_boundary_out = out;
        self.previous_boundary_bit = bit;
        self.boundaries += 1;
        if out - self.last_point_out >= self.span {
            let window = self.window();
            self.pending.push(Point { bit, out, window });
            self.last_point_out = out;
        }
        Ok(())
    }

    fn feed(&mut self, input: *const u8, len: u32) -> i32 {
        self.consumed = 0;
        self.produced = 0;
        if self.stream.ended {
            return if len == 0 { END } else { ERR_TRAILING };
        }
        let (in_start, out_start) = (self.stream.total_in, self.stream.total_out);
        self.stream.z.next_in = input;
        self.stream.z.avail_in = len;
        let mut stalls = 0;
        let status = loop {
            self.stream.z.next_out = self.scratch.as_mut_ptr();
            self.stream.z.avail_out = SCRATCH as u32;
            let (rc, consumed, produced) = self.stream.step(Z_BLOCK);
            if produced > 0 {
                let scratch = core::mem::take(&mut self.scratch);
                self.push_output(&scratch[..produced as usize]);
                self.scratch = scratch;
            }
            match rc {
                Z_STREAM_END => {
                    let Some(end_bit) = self.stream.bit_position() else { break ERR_INTERNAL };
                    self.end_bit = end_bit;
                    break if self.stream.z.avail_in == 0 { END } else { ERR_TRAILING };
                }
                Z_OK => {}
                // No progress was possible: everything given was used and more is needed.
                Z_BUF_ERROR => break OK,
                Z_MEM_ERROR => break ERR_MEMORY,
                _ => break ERR_DATA,
            }
            if let Err(code) = self.boundary() {
                break code;
            }
            if consumed == 0 && produced == 0 {
                // zlib-rs keeps up to 63 bits buffered: after the input is used up, inflate is called again until it
                // makes no progress, or the end of the final block would never be seen.
                if self.stream.z.avail_in == 0 {
                    stalls += 1;
                    if stalls >= 2 {
                        break OK;
                    }
                } else {
                    stalls += 1;
                    if stalls > MAX_STALLS {
                        break ERR_INTERNAL;
                    }
                }
            } else {
                stalls = 0;
            }
            if self.stream.total_out - out_start >= FEED_OUTPUT_BUDGET && self.stream.z.avail_in > 0 {
                break MORE;
            }
        };
        self.consumed = self.stream.total_in - in_start;
        self.produced = self.stream.total_out - out_start;
        status
    }
}

struct Extract {
    stream: Stream,
    consumed: u64,
    produced: u64,
}

enum State {
    Idle,
    Build(Box<Build>),
    Extract(Box<Extract>),
}

thread_local! {
    static STATE: RefCell<State> = const { RefCell::new(State::Idle) };
}

#[no_mangle]
pub extern "C" fn dz_abi_version() -> u32 {
    ABI_VERSION
}

/// Memory for the host to write input into or read output from; null when it cannot be had.
#[no_mangle]
pub extern "C" fn dz_alloc(len: u32) -> *mut u8 {
    match Layout::from_size_align((len as usize).max(1), 8) {
        // SAFETY: the layout has a non-zero size.
        Ok(layout) => unsafe { alloc(layout) },
        Err(_) => core::ptr::null_mut(),
    }
}

/// # Safety
/// `pointer` must come from `dz_alloc(len)` and not have been freed.
#[no_mangle]
pub unsafe extern "C" fn dz_free(pointer: *mut u8, len: u32) {
    if pointer.is_null() {
        return;
    }
    if let Ok(layout) = Layout::from_size_align((len as usize).max(1), 8) {
        dealloc(pointer, layout);
    }
}

/// Ends whatever stream is open and frees everything it held.
#[no_mangle]
pub extern "C" fn dz_end() {
    STATE.with(|state| *state.borrow_mut() = State::Idle);
}

/// Starts a build with checkpoints at least `span` output bytes apart.
#[no_mangle]
pub extern "C" fn dz_build_begin(span: u64) -> i32 {
    if span < MIN_SPAN {
        return ERR_ARGUMENT;
    }
    let stream = match Stream::new() {
        Ok(stream) => stream,
        Err(code) => return code,
    };
    let build = Build {
        stream,
        ring: vec![0; WINDOW],
        ring_pos: 0,
        ring_have: 0,
        crc: 0,
        span,
        last_point_out: 0,
        pending: Vec::new(),
        boundaries: 0,
        previous_boundary_out: 0,
        previous_boundary_bit: 0,
        max_boundary_gap: 0,
        scratch: vec![0; SCRATCH],
        consumed: 0,
        produced: 0,
        end_bit: 0,
    };
    STATE.with(|state| *state.borrow_mut() = State::Build(Box::new(build)));
    OK
}

/// Feeds `len` bytes of the stream. See the module's statuses; `dz_build_info` says how much was used.
///
/// # Safety
/// `input` must point to `len` readable bytes of this module's memory.
#[no_mangle]
pub unsafe extern "C" fn dz_build_feed(input: *const u8, len: u32) -> i32 {
    STATE.with(|state| match &mut *state.borrow_mut() {
        State::Build(build) => build.feed(input, len),
        _ => ERR_STATE,
    })
}

/// Writes 9 values to `out`: consumed and produced by the last feed, total in, total out, CRC-32, boundaries seen,
/// the largest output between two boundaries, checkpoints waiting to be copied out, and the end bit (0 until the
/// stream ended).
///
/// # Safety
/// `out` must point to 9 writable, 8-byte aligned u64 values of this module's memory.
#[no_mangle]
pub unsafe extern "C" fn dz_build_info(out: *mut u64) -> i32 {
    STATE.with(|state| match &*state.borrow() {
        State::Build(build) => {
            let values = [
                build.consumed,
                build.produced,
                build.stream.total_in,
                build.stream.total_out,
                build.crc as u64,
                build.boundaries,
                build.max_boundary_gap,
                build.pending.len() as u64,
                if build.stream.ended { build.end_bit } else { 0 },
            ];
            core::ptr::copy_nonoverlapping(values.as_ptr(), out, values.len());
            OK
        }
        _ => ERR_STATE,
    })
}

/// Copies waiting checkpoint `index`: its bit position and output offset to `meta`, its window to `window` (32 KiB
/// of room). Returns the window's length.
///
/// # Safety
/// `meta` must point to 2 writable u64 values and `window` to 32 KiB of writable memory of this module.
#[no_mangle]
pub unsafe extern "C" fn dz_build_point(index: u32, meta: *mut u64, window: *mut u8) -> i32 {
    STATE.with(|state| match &*state.borrow() {
        State::Build(build) => match build.pending.get(index as usize) {
            Some(point) => {
                *meta = point.bit;
                *meta.add(1) = point.out;
                core::ptr::copy_nonoverlapping(point.window.as_ptr(), window, point.window.len());
                point.window.len() as i32
            }
            None => ERR_ARGUMENT,
        },
        _ => ERR_STATE,
    })
}

/// Drops the waiting checkpoints once the host has copied them out.
#[no_mangle]
pub extern "C" fn dz_build_clear_points() {
    STATE.with(|state| {
        if let State::Build(build) = &mut *state.borrow_mut() {
            build.pending = Vec::new();
        }
    })
}

/// Positions a new stream at a checkpoint: `bits` (0 to 7) unused high bits of the boundary byte, whose value is
/// `value`, and the window `dict` (at most 32 KiB, empty at the stream's start).
///
/// # Safety
/// `dict` must point to `dict_len` readable bytes of this module's memory (or `dict_len` must be 0).
#[no_mangle]
pub unsafe extern "C" fn dz_extract_begin(bits: u32, value: u32, dict: *const u8, dict_len: u32) -> i32 {
    if bits > 7 || dict_len as usize > WINDOW || (bits < 8 && value >> bits != 0) {
        return ERR_ARGUMENT;
    }
    let mut stream = match Stream::new() {
        Ok(stream) => stream,
        Err(code) => return code,
    };
    if inflateReset(&mut *stream.z) != Z_OK {
        return ERR_INTERNAL;
    }
    if bits > 0 && inflatePrime(&mut *stream.z, bits as i32, value as i32) != Z_OK {
        return ERR_ARGUMENT;
    }
    if dict_len > 0 && inflateSetDictionary(&mut *stream.z, dict, dict_len) != Z_OK {
        return ERR_ARGUMENT;
    }
    let extract = Extract { stream, consumed: 0, produced: 0 };
    STATE.with(|state| *state.borrow_mut() = State::Extract(Box::new(extract)));
    OK
}

/// Inflates `len` bytes of input into at most `capacity` bytes at `output`. Returns `OK` (call again: with more input
/// when all was used, or with the rest and more room), `END`, or an error.
///
/// # Safety
/// `input` must point to `len` readable bytes and `output` to `capacity` writable bytes of this module's memory.
#[no_mangle]
pub unsafe extern "C" fn dz_extract_run(input: *const u8, len: u32, output: *mut u8, capacity: u32) -> i32 {
    STATE.with(|state| match &mut *state.borrow_mut() {
        State::Extract(extract) => {
            extract.consumed = 0;
            extract.produced = 0;
            if extract.stream.ended {
                return END;
            }
            extract.stream.z.next_in = input;
            extract.stream.z.avail_in = len;
            extract.stream.z.next_out = output;
            extract.stream.z.avail_out = capacity;
            let (rc, consumed, produced) = extract.stream.step(Z_NO_FLUSH);
            extract.consumed = consumed;
            extract.produced = produced;
            match rc {
                Z_OK | Z_BUF_ERROR => OK,
                Z_STREAM_END => END,
                Z_MEM_ERROR => ERR_MEMORY,
                _ => ERR_DATA,
            }
        }
        _ => ERR_STATE,
    })
}

/// Writes 4 values to `out`: consumed and produced by the last run, total in, total out.
///
/// # Safety
/// `out` must point to 4 writable, 8-byte aligned u64 values of this module's memory.
#[no_mangle]
pub unsafe extern "C" fn dz_extract_info(out: *mut u64) -> i32 {
    STATE.with(|state| match &*state.borrow() {
        State::Extract(extract) => {
            let values = [
                extract.consumed,
                extract.produced,
                extract.stream.total_in,
                extract.stream.total_out,
            ];
            core::ptr::copy_nonoverlapping(values.as_ptr(), out, values.len());
            OK
        }
        _ => ERR_STATE,
    })
}

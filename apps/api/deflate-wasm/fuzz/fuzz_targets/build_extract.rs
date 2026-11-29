//! Differential, coverage-guided fuzzing of the Deflate index engine (M3): the engine's build and extract, through
//! its exported ABI exactly as the API's worker drives it, against a one-shot zlib-rs inflate (see `reference`), with
//! miniz_oxide as an independent check of the output.
//!
//! Input: a flags byte, a parameter byte, two seed bytes, then a payload. With flag bit 0 the payload is first
//! repeated and compressed by miniz_oxide (so most cases are valid streams with many blocks), and with bit 1 a few of
//! its bytes are then flipped; otherwise the payload is fed as raw Deflate. The build is fed in chunks of
//! fuzz-chosen sizes. Then:
//!
//! - the engine (with the host's END rule) and the reference agree on whether the stream is valid, and on its length
//!   and CRC-32;
//! - every checkpoint, re-entered with `dz_extract_begin`, yields exactly the reference's bytes from its offset;
//! - nothing panics, aborts or touches memory it should not (AddressSanitizer).
#![no_main]

use libfuzzer_sys::fuzz_target;

#[path = "../../src/lib.rs"]
#[allow(dead_code)]
mod engine;

const OK: i32 = 0;
const END: i32 = 1;
const MORE: i32 = 2;
const WINDOW: usize = 32 * 1024;
const MAX_OUT: usize = 8 * 1024 * 1024;

struct Point {
    bit: u64,
    out: u64,
    window: Vec<u8>,
}

fn drain(points: &mut Vec<Point>) {
    let mut info = [0u64; 9];
    // SAFETY: 9 aligned u64 values.
    unsafe { engine::dz_build_info(info.as_mut_ptr()) };
    for i in 0..info[7] as u32 {
        let mut meta = [0u64; 2];
        let mut window = vec![0u8; WINDOW];
        // SAFETY: 2 u64 values and 32 KiB of room.
        let len = unsafe { engine::dz_build_point(i, meta.as_mut_ptr(), window.as_mut_ptr()) };
        assert!(len >= 0 && len as usize <= WINDOW, "point {i}: {len}");
        window.truncate(len as usize);
        points.push(Point { bit: meta[0], out: meta[1], window });
    }
    engine::dz_build_clear_points();
}

struct Built {
    status: i32,
    total_out: u64,
    crc: u32,
    points: Vec<Point>,
}

fn build(stream: &[u8], span: u64, mut seed: u32) -> Built {
    assert_eq!(engine::dz_build_begin(span), OK);
    let mut points = Vec::new();
    let mut at = 0usize;
    let mut status;
    loop {
        seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12_345);
        let size = 1 + (seed >> 16) as usize % 8192;
        let chunk = &stream[at..(at + size).min(stream.len())];
        // SAFETY: `chunk` is a valid slice.
        status = unsafe { engine::dz_build_feed(chunk.as_ptr(), chunk.len() as u32) };
        let mut info = [0u64; 9];
        // SAFETY: 9 aligned u64 values.
        unsafe { engine::dz_build_info(info.as_mut_ptr()) };
        drain(&mut points);
        assert!(info[0] <= chunk.len() as u64, "consumed more than given");
        if info[3] > MAX_OUT as u64 {
            status = -100;
            break;
        }
        match status {
            OK => {
                assert_eq!(info[0], chunk.len() as u64, "OK leaves no input unused");
                at += chunk.len();
                if chunk.is_empty() {
                    break; // the stream needs more than there is: truncated
                }
            }
            MORE => {
                assert!(info[0] < chunk.len() as u64, "MORE leaves input");
                at += info[0] as usize;
            }
            _ => break,
        }
    }
    let mut info = [0u64; 9];
    // SAFETY: 9 aligned u64 values.
    unsafe { engine::dz_build_info(info.as_mut_ptr()) };
    engine::dz_end();
    // END means the stream ended with all the input given so far used; the host (worker-source.ts) then accepts it
    // only if that was the whole entry and the final block ends in its last byte. The same rule here.
    let len = stream.len() as u64;
    if status == END && (info[2] != len || info[8].div_ceil(8) != len) {
        status = -2;
    }
    Built { status, total_out: info[3], crc: info[4] as u32, points }
}

fn extract(stream: &[u8], point: &Point, want: usize) -> Result<Vec<u8>, i32> {
    let byte = (point.bit / 8) as usize;
    let offset = (point.bit % 8) as u32;
    if byte > stream.len() || (offset > 0 && byte >= stream.len()) {
        return Err(-200);
    }
    let bits = if offset > 0 { 8 - offset } else { 0 };
    let value = if offset > 0 { (stream[byte] >> offset) as u32 } else { 0 };
    // SAFETY: the window is a valid slice.
    let rc = unsafe {
        engine::dz_extract_begin(bits, value, point.window.as_ptr(), point.window.len() as u32)
    };
    if rc != OK {
        return Err(rc);
    }
    let mut at = byte + usize::from(offset > 0);
    let mut out = Vec::with_capacity(want);
    let mut buffer = vec![0u8; 4096 + (at % 5000)];
    while out.len() < want {
        let input = &stream[at.min(stream.len())..];
        let room = buffer.len().min(want - out.len()) as u32;
        // SAFETY: valid input slice and output buffer of at least `room` bytes.
        let rc = unsafe {
            engine::dz_extract_run(input.as_ptr(), input.len() as u32, buffer.as_mut_ptr(), room)
        };
        let mut info = [0u64; 4];
        // SAFETY: 4 aligned u64 values.
        unsafe { engine::dz_extract_info(info.as_mut_ptr()) };
        assert!(info[0] <= input.len() as u64 && info[1] <= room as u64);
        out.extend_from_slice(&buffer[..info[1] as usize]);
        at += info[0] as usize;
        match rc {
            OK if info[0] == 0 && info[1] == 0 => break,
            OK => {}
            END => break,
            other => {
                engine::dz_end();
                return Err(other);
            }
        }
    }
    engine::dz_end();
    Ok(out)
}

fn crc32(data: &[u8]) -> u32 {
    let mut crc = 0xffff_ffffu32;
    for &b in data {
        crc ^= b as u32;
        for _ in 0..8 {
            crc = if crc & 1 != 0 { (crc >> 1) ^ 0xedb8_8320 } else { crc >> 1 };
        }
    }
    !crc
}

/// The validity reference: the whole stream inflated by zlib-rs in one `inflate(Z_FINISH)` call, as zlib itself
/// would (the engine drives the same library block by block, in chunks: this checks that driving). Some when it is one
/// valid raw Deflate stream with nothing after its final block.
///
/// miniz_oxide is not the validity reference: it accepts some streams zlib refuses (an incomplete distance code set,
/// found by this fuzzer in its first seconds), and decodes them to other bytes. It is the independent check of the
/// output whenever both accept.
fn reference(stream: &[u8]) -> Option<Vec<u8>> {
    use libz_rs_sys::*;
    let mut out = vec![0u8; MAX_OUT + 1];
    let mut z = z_stream::default();
    // SAFETY: a zeroed stream, raw Deflate; input and output are valid slices alive for the calls.
    unsafe {
        if inflateInit2_(&mut z, -15, zlibVersion(), core::mem::size_of::<z_stream>() as i32) != Z_OK {
            return None;
        }
        z.next_in = stream.as_ptr();
        z.avail_in = stream.len() as u32;
        z.next_out = out.as_mut_ptr();
        z.avail_out = out.len() as u32;
        let rc = inflate(&mut z, Z_FINISH);
        let (left, made) = (z.avail_in, z.total_out as usize);
        inflateEnd(&mut z);
        if rc != Z_STREAM_END || left != 0 || made > MAX_OUT {
            return None;
        }
        out.truncate(made);
    }
    if let Some(other) = miniz(stream) {
        assert!(other == out, "zlib-rs and miniz_oxide both accept the stream but decode it differently");
    }
    Some(out)
}

fn miniz(stream: &[u8]) -> Option<Vec<u8>> {
    use miniz_oxide::inflate::core::{decompress, inflate_flags, DecompressorOxide};
    use miniz_oxide::inflate::TINFLStatus;
    let mut state = DecompressorOxide::new();
    let mut out = vec![0u8; MAX_OUT + 1];
    let flags = inflate_flags::TINFL_FLAG_USING_NON_WRAPPING_OUTPUT_BUF;
    let (status, used, made) = decompress(&mut state, stream, &mut out, 0, flags);
    if status != TINFLStatus::Done || used != stream.len() || made > MAX_OUT {
        return None;
    }
    out.truncate(made);
    Some(out)
}

fuzz_target!(|data: &[u8]| {
    if data.len() < 4 {
        return;
    }
    let (flags, param, seed) = (data[0], data[1], u16::from_le_bytes([data[2], data[3]]));
    let payload = &data[4..];
    let stream: Vec<u8> = if flags & 1 != 0 {
        let repeats = 1 + (param >> 4) as usize * 8;
        let mut plain = Vec::with_capacity(payload.len() * repeats);
        for i in 0..repeats {
            plain.extend_from_slice(payload);
            plain.push(i as u8);
        }
        let mut stream = miniz_oxide::deflate::compress_to_vec(&plain, (param & 0x0f) % 11);
        if flags & 2 != 0 && !stream.is_empty() {
            let mut s = seed as usize;
            for _ in 0..1 + (flags >> 5) {
                s = s.wrapping_mul(2_654_435_761).wrapping_add(1);
                let at = s % stream.len();
                stream[at] ^= 1 << (s >> 8 & 7);
            }
        }
        stream
    } else {
        payload.to_vec()
    };
    let span = 32 * 1024 << (flags >> 2 & 3);
    let built = build(&stream, span, seed as u32);
    let expected = reference(&stream);
    match (&expected, built.status) {
        (Some(plain), END) => {
            assert_eq!(built.total_out, plain.len() as u64, "length");
            assert_eq!(built.crc, crc32(plain), "CRC-32");
        }
        (Some(plain), status) => {
            // The engine refused what the reference accepts: allowed only when the output limit was hit.
            assert!(status == -100 && plain.len() > MAX_OUT / 2, "engine refused a valid stream: {status}");
        }
        (None, END) => panic!("engine accepted a stream the reference refuses"),
        (None, _) => {}
    }
    let Some(plain) = expected else { return };
    if built.status != END {
        return;
    }
    let mut previous = 0u64;
    for point in built.points.iter().take(12) {
        assert!(point.out > previous || previous == 0, "checkpoints in order");
        assert!(point.out <= plain.len() as u64);
        assert!(point.bit <= stream.len() as u64 * 8);
        let start = point.out as usize;
        let have = start.min(WINDOW);
        assert_eq!(point.window.as_slice(), &plain[start - have..start], "window at {start}");
        let want = (plain.len() - start).min(64 * 1024 + (seed as usize % 4096));
        let got = extract(&stream, point, want).expect("extract from a checkpoint");
        assert_eq!(got.len(), want, "extracted length at {start}");
        assert!(got == plain[start..start + want], "extracted bytes at {start}");
        previous = point.out;
    }
});

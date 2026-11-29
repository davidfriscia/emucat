/**
 * The Deflate index engine's worker thread (decision 0063), as source text: it is started with `eval`, like the NTFS
 * reader's, so that it needs no file of its own beside the compiled server and nothing can change what it runs. It
 * instantiates the verified WebAssembly module with a memory the host bounds, and runs one job at a time.
 *
 * The worker never asks the main thread for anything: compressed bytes are pushed to it (transferred, not copied),
 * and it answers with results. So it cannot wait on the main thread, and a worker of this pool and an NTFS worker
 * (which does wait on the main thread for its reads) can never wait on each other.
 *
 * Jobs:
 * - Build: `build-begin`, then `build-chunk` messages in order (the last one marked), each answered by a
 *   `build-progress` once used; the end is `build-done` with the checkpoints, or `build-failed` with a code. The
 *   stream is checked as it goes (output beyond the declared size, a checkpoint gap beyond the limit, an index beyond
 *   its budget stop it at once) and at its end (exactly the declared compressed and uncompressed sizes, nothing after
 *   the final block, the CRC-32).
 * - Extract: `extract` with a checkpoint (its bit offset in its first byte, its window), the compressed bytes from
 *   the byte that holds its bit on, how much output to skip and how much to return; the answer is `extract-done` with exactly that many
 *   bytes, or `extract-failed`.
 *
 * Failure codes: deflate_invalid, size_mismatch, crc_mismatch, index_too_large, gap_exceeded, truncated, memory,
 * internal. A trap in the module (a defect, or memory beyond its maximum) ends the worker; the host treats that as a
 * worker failure.
 */
export const DEFLATE_WORKER_SOURCE = String.raw`
'use strict';
const { parentPort, workerData } = require('node:worker_threads');
const zlib = require('node:zlib');
const { module, initialPages, maximumPages } = workerData;
const memory = new WebAssembly.Memory({ initial: initialPages, maximum: maximumPages });
const api = new WebAssembly.Instance(module, { env: { memory } }).exports;
if (api.dz_abi_version() !== 1) throw new Error('Unexpected Deflate engine ABI');

const WINDOW = 32768;
const IO = 1 << 20;
const POINT_BYTES = 64;
const ERR_TRAILING = -2;
const ERR_MEMORY = -3;
const inPtr = api.dz_alloc(IO);
const outPtr = api.dz_alloc(IO);
const infoPtr = api.dz_alloc(9 * 8);
const metaPtr = api.dz_alloc(2 * 8);
const winPtr = api.dz_alloc(WINDOW);
if (!inPtr || !outPtr || !infoPtr || !metaPtr || !winPtr) throw new Error('No memory for the engine');

const bytes = () => new Uint8Array(memory.buffer);
/** The engine's counters, written by dz_build_info or dz_extract_info into the info buffer and read back. */
const readInfo = (write, count) => {
  if (write(infoPtr) !== 0) throw new Failure('internal');
  return Array.from(new BigUint64Array(memory.buffer, infoPtr, count), Number);
};
const info = (count) => readInfo(api.dz_build_info, count);
const extractInfo = (count) => readInfo(api.dz_extract_info, count);

class Failure extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}
const statusFailure = (rc) =>
  new Failure(rc === ERR_MEMORY ? 'memory' : rc === ERR_TRAILING || rc === -1 ? 'deflate_invalid' : 'internal');

let build = null;

function beginBuild(message) {
  api.dz_end();
  const rc = api.dz_build_begin(BigInt(message.span));
  if (rc !== 0) throw statusFailure(rc);
  build = {
    id: message.id,
    span: message.span,
    compressedSize: message.compressedSize,
    uncompressedSize: message.uncompressedSize,
    crc32: message.crc32 >>> 0,
    maxIndexBytes: message.maxIndexBytes,
    maxGapBytes: message.maxGapBytes,
    // The start of a raw stream is always a restart point: bit 0, no window. Z_BLOCK never reports it.
    bits: [0],
    outs: [0],
    windows: [Buffer.alloc(0)],
    rawLengths: [0],
    deflated: [0],
    indexBytes: POINT_BYTES,
    rawWindowBytes: 0,
    ended: false,
    fed: 0,
    status: 0,
    total: null,
  };
}

function drain() {
  const values = info(9);
  const pending = values[7];
  for (let index = 0; index < pending; index += 1) {
    const length = api.dz_build_point(index, metaPtr, winPtr);
    if (length < 0) throw new Failure('internal');
    const meta = new BigUint64Array(memory.buffer, metaPtr, 2);
    const bit = Number(meta[0]);
    const out = Number(meta[1]);
    const raw = Buffer.from(bytes().subarray(winPtr, winPtr + length));
    // A window is kept deflated when that is smaller: the windows of a disk image are often zeros.
    const packed = length > 0 ? zlib.deflateRawSync(raw, { level: 1 }) : raw;
    const keep = packed.length < raw.length ? packed : raw;
    const previousOut = build.outs[build.outs.length - 1];
    if (out - previousOut > build.maxGapBytes) throw new Failure('gap_exceeded');
    build.bits.push(bit);
    build.outs.push(out);
    build.windows.push(keep);
    build.rawLengths.push(length);
    build.deflated.push(keep === packed && length > 0 ? 1 : 0);
    build.indexBytes += keep.length + POINT_BYTES;
    build.rawWindowBytes += length;
    if (build.indexBytes > build.maxIndexBytes) throw new Failure('index_too_large');
  }
  if (pending > 0) api.dz_build_clear_points();
  return values;
}

function feed(chunk) {
  const view = new Uint8Array(chunk);
  for (let at = 0; at < view.length; at += IO) {
    const slice = view.subarray(at, Math.min(view.length, at + IO));
    if (build.ended) throw new Failure('deflate_invalid');
    bytes().set(slice, inPtr);
    let used = 0;
    for (;;) {
      const rc = api.dz_build_feed(inPtr + used, slice.length - used);
      const values = drain();
      if (rc < 0) throw statusFailure(rc);
      used += values[0];
      build.total = values;
      if (values[3] > build.uncompressedSize) throw new Failure('size_mismatch');
      const lastOut = build.outs[build.outs.length - 1];
      if (values[3] - lastOut > build.maxGapBytes) throw new Failure('gap_exceeded');
      if (rc === 1) {
        build.ended = true;
        if (used !== slice.length) throw new Failure('deflate_invalid');
        break;
      }
      if (rc === 0) {
        if (used !== slice.length) throw new Failure('internal');
        break;
      }
      // rc === 2: stopped at the output budget, with input left.
    }
  }
  build.fed += view.length;
}

function finishBuild() {
  const values = build.total ?? info(9);
  if (!build.ended) throw new Failure('truncated');
  const [, , totalIn, totalOut, crc, boundaries, maxBoundaryGap, , endBit] = values;
  if (totalOut !== build.uncompressedSize) throw new Failure('size_mismatch');
  // The stream must end in the last byte of the entry: nothing after the final block, nothing missing.
  if (totalIn !== build.compressedSize || Math.ceil(endBit / 8) !== build.compressedSize) {
    throw new Failure(totalIn < build.compressedSize ? 'deflate_invalid' : 'size_mismatch');
  }
  if ((crc >>> 0) !== build.crc32) throw new Failure('crc_mismatch');
  const lastOut = build.outs[build.outs.length - 1];
  if (build.uncompressedSize - lastOut > build.maxGapBytes) throw new Failure('gap_exceeded');
  const count = build.bits.length;
  const bitsArray = new Float64Array(build.bits);
  const outsArray = new Float64Array(build.outs);
  const offsets = new Float64Array(count + 1);
  let total = 0;
  for (let index = 0; index < count; index += 1) {
    offsets[index] = total;
    total += build.windows[index].length;
  }
  offsets[count] = total;
  const windows = new Uint8Array(new ArrayBuffer(total));
  for (let index = 0; index < count; index += 1) windows.set(build.windows[index], offsets[index]);
  const rawLengths = new Uint32Array(build.rawLengths);
  const deflated = new Uint8Array(build.deflated);
  const result = {
    type: 'build-done',
    id: build.id,
    bits: bitsArray.buffer,
    outs: outsArray.buffer,
    offsets: offsets.buffer,
    rawLengths: rawLengths.buffer,
    deflated: deflated.buffer,
    windows: windows.buffer,
    stats: {
      boundaries,
      maxBoundaryGap,
      indexBytes: build.indexBytes,
      rawWindowBytes: build.rawWindowBytes,
      wasmMemoryBytes: memory.buffer.byteLength,
    },
  };
  build = null;
  api.dz_end();
  parentPort.postMessage(result, [
    result.bits,
    result.outs,
    result.offsets,
    result.rawLengths,
    result.deflated,
    result.windows,
  ]);
}

function extract(message) {
  const { bitOffset, windowLength, skip, length } = message;
  let window = message.window ? Buffer.from(message.window) : Buffer.alloc(0);
  if (message.windowDeflated) {
    try {
      window = zlib.inflateRawSync(window, { maxOutputLength: WINDOW });
    } catch {
      throw new Failure('internal');
    }
  }
  if (window.length !== windowLength || window.length > WINDOW) throw new Failure('internal');
  // The input starts at the byte that holds the checkpoint's bit. Its high 8 - bitOffset bits are the first of the
  // next block; the decoder is primed with them and reads on from the next byte.
  const input = new Uint8Array(message.input);
  if (!Number.isInteger(bitOffset) || bitOffset < 0 || bitOffset > 7) throw new Failure('internal');
  if (bitOffset > 0 && input.length === 0) throw new Failure('truncated');
  const bits = bitOffset > 0 ? 8 - bitOffset : 0;
  const value = bitOffset > 0 ? input[0] >> bitOffset : 0;
  bytes().set(window, winPtr);
  const rc = api.dz_extract_begin(bits, value, winPtr, window.length);
  if (rc !== 0) throw statusFailure(rc);
  const want = skip + length;
  const result = new Uint8Array(new ArrayBuffer(length));
  let produced = 0;
  let at = bitOffset > 0 ? 1 : 0;
  let stalls = 0;
  while (produced < want) {
    if (at >= input.length) throw new Failure('truncated');
    const slice = input.subarray(at, Math.min(input.length, at + IO));
    bytes().set(slice, inPtr);
    let used = 0;
    while (used < slice.length && produced < want) {
      const room = Math.min(IO, want - produced);
      const status = api.dz_extract_run(inPtr + used, slice.length - used, outPtr, room);
      if (status < 0) throw statusFailure(status);
      const [consumed, made] = extractInfo(2);
      if (made > 0) {
        const from = Math.max(produced, skip);
        const to = Math.min(produced + made, want);
        if (to > from) {
          result.set(bytes().subarray(outPtr + (from - produced), outPtr + (to - produced)), from - skip);
        }
        produced += made;
      }
      used += consumed;
      if (status === 1 && produced < want) throw new Failure('truncated');
      if (consumed === 0 && made === 0) {
        stalls += 1;
        if (stalls > 4) throw new Failure('truncated');
      } else stalls = 0;
    }
    at += used;
  }
  api.dz_end();
  parentPort.postMessage({ type: 'extract-done', id: message.id, data: result.buffer }, [result.buffer]);
}

parentPort.on('message', (message) => {
  try {
    switch (message.type) {
      case 'build-begin':
        beginBuild(message);
        break;
      case 'build-chunk':
        if (!build || build.id !== message.id) throw new Failure('internal');
        feed(message.data);
        parentPort.postMessage({ type: 'build-progress', id: message.id, compressedDone: build.fed });
        if (message.last) finishBuild();
        break;
      case 'extract':
        extract(message);
        break;
      default:
        throw new Failure('internal');
    }
  } catch (error) {
    const code = error instanceof Failure ? error.code : 'internal';
    build = null;
    api.dz_end();
    parentPort.postMessage({
      type: message.type === 'extract' ? 'extract-failed' : 'build-failed',
      id: message.id,
      code,
    });
  }
});
`;

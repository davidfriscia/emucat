/**
 * The NTFS reader's worker thread (decision 0062), as source text: it is started with `eval`, so that it needs no
 * file of its own beside the compiled server and nothing can change what it runs. It instantiates the verified
 * WebAssembly module with a memory the host bounds, and answers one call at a time.
 *
 * The module's only way out is `host.read`, which is synchronous: the worker asks the main thread for the bytes and
 * waits on a shared control word until they have been written to a shared buffer (or the read failed or was given
 * up on), then copies them into the module's memory. The worker has no access to the repository, the archive or
 * anything else of the server; it sees only the bytes of its own volume, and only those the main thread hands it
 * after checking the range and charging the operation's budget.
 *
 * Messages in: `{ type: 'call', id, name, args }`. Messages out: `{ type: 'read', offset, length }` (the worker then
 * waits) and `{ type: 'result', id, status, json, data? }`.
 */
export const NTFS_WORKER_SOURCE = String.raw`
'use strict';
const { parentPort, workerData } = require('node:worker_threads');
const { module, control, data, initialPages, maximumPages, readTimeoutMs } = workerData;
const controlWords = new Int32Array(control);
const shared = new Uint8Array(data);
const memory = new WebAssembly.Memory({ initial: initialPages, maximum: maximumPages });
let instance;

function hostRead(offset, length, destination) {
  if (length > shared.length) return -1;
  Atomics.store(controlWords, 0, 1);
  parentPort.postMessage({ type: 'read', offset: Number(offset), length });
  const outcome = Atomics.wait(controlWords, 0, 1, readTimeoutMs);
  if (outcome === 'timed-out') return -1;
  const got = Atomics.load(controlWords, 1);
  Atomics.store(controlWords, 0, 0);
  if (got < 0 || got > length) return -1;
  new Uint8Array(memory.buffer, destination, got).set(shared.subarray(0, got));
  return got;
}

instance = new WebAssembly.Instance(module, { env: { memory }, host: { read: hostRead } });
const api = instance.exports;
if (api.nw_abi_version() !== 1) throw new Error('Unexpected NTFS reader ABI');

function output() {
  const length = api.nw_output_len();
  const text = Buffer.from(memory.buffer, api.nw_output_ptr(), length).toString('utf8');
  api.nw_output_clear();
  return text;
}

parentPort.on('message', (message) => {
  if (message.type !== 'call') return;
  const { id, name, args } = message;
  let status;
  let bytes = null;
  switch (name) {
    case 'open':
      status = api.nw_open(BigInt(args[0]));
      break;
    case 'list':
      status = api.nw_list(BigInt(args[0]), args[1], args[2], args[3] ? 1 : 0);
      break;
    case 'stat':
      status = api.nw_stat(BigInt(args[0]), args[1]);
      break;
    case 'read': {
      const length = args[3];
      const pointer = api.nw_alloc(length);
      if (pointer === 0) {
        parentPort.postMessage({ type: 'result', id, status: -2, json: '' });
        return;
      }
      try {
        status = api.nw_read(BigInt(args[0]), args[1], BigInt(args[2]), length, pointer);
        if (status === 0) bytes = new Uint8Array(memory.buffer, pointer, length).slice().buffer;
      } finally {
        api.nw_free(pointer, length);
      }
      break;
    }
    case 'close':
      api.nw_close();
      status = 0;
      break;
    default:
      status = -2;
  }
  const json = name === 'close' ? '' : output();
  parentPort.postMessage({ type: 'result', id, status, json, data: bytes }, bytes ? [bytes] : []);
});
`;

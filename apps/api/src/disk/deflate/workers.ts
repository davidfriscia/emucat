import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Worker } from 'node:worker_threads';
import { DiskError } from '../errors.js';
import type { MemoryBudget, Reservation } from '../io.js';
import type { DeflateIndexPolicy } from '../policy.js';
import { DEFLATE_WASM } from './deflate-artifact.js';
import { DEFLATE_WORKER_SOURCE } from './worker-source.js';

/**
 * The Deflate index engine's workers (decision 0063): a small, bounded pool of `worker_threads` running the verified
 * WebAssembly module. A build holds one worker for its whole pass; a random read holds one for one decode. The
 * coordinator allows fewer builds at once than there are workers, so random reads of open disks always find one.
 *
 * Every worker has a bounded JavaScript heap and a WebAssembly memory of at most `workerMaxMemoryPages`, and is counted
 * against the process's memory budget for as long as it lives. A job that is cancelled while it runs, takes longer
 * than its deadline, traps or makes its worker exit, ends that worker: its memory is released by the thread's end,
 * whatever state the module was in. The next job starts a new one. Idle workers end after `workerIdleMs`.
 */

/** A compiled module; the API has no DOM types, and passes it to workers only. */
type WasmModule = object;
const wasm = (
  globalThis as unknown as { WebAssembly: { Module: new (bytes: Uint8Array) => WasmModule } }
).WebAssembly;
let compiled: WasmModule | null = null;

/** The verified module, compiled once. Any other file than the one recorded is refused. */
export function deflateModule(): WasmModule {
  if (compiled) return compiled;
  const bytes = readFileSync(new URL('../../../wasm/deflate-index.wasm', import.meta.url));
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (bytes.length !== DEFLATE_WASM.sizeBytes || sha256 !== DEFLATE_WASM.sha256) {
    throw new DiskError('disk_worker_failed', 'The Deflate engine is not the recorded artifact');
  }
  compiled = new wasm.Module(bytes);
  return compiled;
}

/** Failure codes a worker reports for the data it was given (never for itself). */
export type EngineFailure =
  | 'deflate_invalid'
  | 'size_mismatch'
  | 'crc_mismatch'
  | 'index_too_large'
  | 'gap_exceeded'
  | 'truncated'
  | 'memory'
  | 'internal';

/** A failure the engine found in the stream or its limits. */
export class EngineError extends Error {
  override readonly name = 'EngineError';
  constructor(readonly code: EngineFailure) {
    super(code);
  }
}

interface Message {
  type: string;
  id: number;
  [key: string]: unknown;
}

let nextJob = 1;

/** One worker thread, with one job at a time. */
export class EngineWorker {
  private readonly worker: Worker;
  private listener: ((message: Message) => void) | null = null;
  private failure: ((error: Error) => void) | null = null;
  private exited = false;
  idleTimer: NodeJS.Timeout | null = null;

  constructor(
    policy: DeflateIndexPolicy,
    private readonly reservation: Reservation,
    private readonly onExit: (worker: EngineWorker) => void,
  ) {
    this.worker = new Worker(DEFLATE_WORKER_SOURCE, {
      eval: true,
      workerData: {
        module: deflateModule(),
        initialPages: 64,
        maximumPages: policy.workerMaxMemoryPages,
      },
      resourceLimits: {
        maxOldGenerationSizeMb: policy.workerHeapMb,
        maxYoungGenerationSizeMb: 8,
        codeRangeSizeMb: 16,
        stackSizeMb: 4,
      },
      stdout: true,
      stderr: true,
    });
    this.worker.unref();
    this.worker.on('message', (message: Message) => this.listener?.(message));
    this.worker.on('error', () => this.fail(new DiskError('disk_worker_failed', 'Worker error')));
    this.worker.on('exit', () => {
      this.exited = true;
      this.reservation.release();
      this.fail(new DiskError('disk_worker_failed', 'Worker exited'));
      this.onExit(this);
    });
  }

  get alive(): boolean {
    return !this.exited;
  }

  private fail(error: Error): void {
    const failure = this.failure;
    this.listener = null;
    this.failure = null;
    failure?.(error);
  }

  terminate(): void {
    if (this.exited) return;
    void this.worker.terminate().catch(() => undefined);
  }

  /** Starts a job: `onMessage` sees its messages until `done`. A worker failure rejects through `onFailure`. */
  run(onMessage: (message: Message) => void, onFailure: (error: Error) => void): number {
    if (this.exited) throw new DiskError('disk_worker_failed', 'Worker exited');
    const id = nextJob++;
    this.listener = (message) => {
      if (message.id === id) onMessage(message);
    };
    this.failure = onFailure;
    return id;
  }

  done(): void {
    this.listener = null;
    this.failure = null;
  }

  post(message: Message, transfer: ArrayBuffer[] = []): void {
    this.worker.postMessage(message, transfer);
  }
}

interface Waiter {
  resolve: (worker: EngineWorker) => void;
  reject: (error: unknown) => void;
}

/** Bounded workers and a FIFO of jobs waiting for one. */
export class EngineWorkers {
  private readonly idle: EngineWorker[] = [];
  private readonly all = new Set<EngineWorker>();
  private readonly waiting: Waiter[] = [];
  private closed = false;

  constructor(
    private readonly policy: DeflateIndexPolicy,
    readonly memory: MemoryBudget,
  ) {}

  get count(): number {
    return this.all.size;
  }

  get busy(): number {
    return this.all.size - this.idle.length;
  }

  get queued(): number {
    return this.waiting.length;
  }

  /** A worker for one job, waiting in order for one to be free. Never more than `workers`, nor beyond the budget. */
  acquire(signal: AbortSignal): Promise<EngineWorker> {
    if (this.closed) return Promise.reject(new DiskError('disk_worker_failed', 'Closed'));
    if (signal.aborted) return Promise.reject(signal.reason);
    let ready: EngineWorker | null;
    try {
      ready = this.take();
    } catch (error) {
      return Promise.reject(error);
    }
    if (ready) return Promise.resolve(ready);
    return new Promise<EngineWorker>((resolve, reject) => {
      const waiter: Waiter = {
        resolve: (worker) => {
          signal.removeEventListener('abort', onAbort);
          resolve(worker);
        },
        reject: (error) => {
          signal.removeEventListener('abort', onAbort);
          reject(error);
        },
      };
      const onAbort = () => {
        const index = this.waiting.indexOf(waiter);
        if (index >= 0) this.waiting.splice(index, 1);
        reject(signal.reason);
      };
      signal.addEventListener('abort', onAbort, { once: true });
      this.waiting.push(waiter);
    });
  }

  private take(): EngineWorker | null {
    while (this.idle.length > 0) {
      const worker = this.idle.pop() as EngineWorker;
      if (worker.idleTimer) clearTimeout(worker.idleTimer);
      worker.idleTimer = null;
      if (worker.alive) return worker;
    }
    if (this.all.size >= this.policy.workers) return null;
    const reservation = this.memory.tryReserve(this.policy.workerReservationBytes);
    if (!reservation) {
      if (this.all.size === 0) {
        throw new DiskError('disk_resource_limit', 'No memory for a Deflate worker');
      }
      return null;
    }
    const worker = new EngineWorker(this.policy, reservation, (ended) => this.forget(ended));
    this.all.add(worker);
    return worker;
  }

  private forget(worker: EngineWorker): void {
    this.all.delete(worker);
    const index = this.idle.indexOf(worker);
    if (index >= 0) this.idle.splice(index, 1);
    if (worker.idleTimer) clearTimeout(worker.idleTimer);
    this.wake();
  }

  private wake(): void {
    while (this.waiting.length > 0) {
      let worker: EngineWorker | null;
      try {
        worker = this.take();
      } catch (error) {
        (this.waiting.shift() as Waiter).reject(error);
        continue;
      }
      if (!worker) return;
      (this.waiting.shift() as Waiter).resolve(worker);
    }
  }

  /** Gives a worker back after a job; one whose job did not end cleanly is ended instead. */
  release(worker: EngineWorker, healthy: boolean): void {
    worker.done();
    if (!healthy || !worker.alive || this.closed) {
      worker.terminate();
      return;
    }
    const next = this.waiting.shift();
    if (next) {
      next.resolve(worker);
      return;
    }
    this.idle.push(worker);
    worker.idleTimer = setTimeout(() => {
      const index = this.idle.indexOf(worker);
      if (index >= 0) {
        this.idle.splice(index, 1);
        worker.terminate();
      }
    }, this.policy.workerIdleMs);
    worker.idleTimer.unref();
  }

  close(): void {
    this.closed = true;
    for (const waiter of this.waiting.splice(0)) {
      waiter.reject(new DiskError('disk_worker_failed', 'Closed'));
    }
    for (const worker of [...this.all]) worker.terminate();
  }
}

/** The checkpoint a random read starts from, and what it needs. */
export interface ExtractJob {
  bitOffset: number;
  window: Buffer;
  windowLength: number;
  windowDeflated: boolean;
  /** Compressed bytes from the checkpoint's byte on. */
  input: Buffer;
  /** Output bytes to decode and drop before the first one returned. */
  skip: number;
  length: number;
}

/**
 * A new `ArrayBuffer` holding exactly `data`, to be transferred to a worker. Always a copy: the bytes may be a view of
 * memory something else keeps (an index's windows, a reader's buffer), which a transfer would detach. One copy of each
 * chunk is the whole cost; the worker then owns it without another.
 */
export function ownBuffer(data: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(data.byteLength);
  new Uint8Array(copy).set(data);
  return copy;
}

/**
 * Decodes `length` bytes after `skip` bytes from a checkpoint, in a worker. A cancelled or late job ends its worker.
 */
export async function extract(
  workers: EngineWorkers,
  job: ExtractJob,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<Buffer> {
  const worker = await workers.acquire(signal);
  let healthy = false;
  try {
    return await new Promise<Buffer>((resolve, reject) => {
      const finish = (error: unknown, value?: Buffer) => {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        if (error) reject(error);
        else resolve(value as Buffer);
      };
      const onAbort = () => finish(signal.reason);
      const timer = setTimeout(
        () => finish(new DiskError('disk_timeout', 'A Deflate read took too long')),
        timeoutMs,
      );
      timer.unref();
      signal.addEventListener('abort', onAbort, { once: true });
      const id = worker.run(
        (message) => {
          if (message.type === 'extract-done') {
            healthy = true;
            finish(null, Buffer.from(message.data as ArrayBuffer));
          } else if (message.type === 'extract-failed') {
            healthy = true;
            finish(new EngineError(message.code as EngineFailure));
          }
        },
        (error) => finish(error),
      );
      const input = ownBuffer(job.input);
      const window = job.window.length > 0 ? ownBuffer(job.window) : null;
      worker.post(
        {
          type: 'extract',
          id,
          bitOffset: job.bitOffset,
          window,
          windowLength: job.windowLength,
          windowDeflated: job.windowDeflated,
          input,
          skip: job.skip,
          length: job.length,
        },
        [input, ...(window ? [window] : [])],
      );
    });
  } finally {
    workers.release(worker, healthy);
  }
}

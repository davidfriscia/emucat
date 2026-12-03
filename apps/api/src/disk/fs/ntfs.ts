import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Worker } from 'node:worker_threads';
import { guestSegmentProblem, type DiskFact, type GuestEntry } from '@emucat/contracts';
import { DiskError } from '../errors.js';
import {
  checkRange,
  raceAbort,
  type ByteSource,
  type MemoryBudget,
  type ReadContext,
  type Reservation,
} from '../io.js';
import type { DiskPolicy } from '../policy.js';
import { NTFS_WASM } from './ntfs-artifact.js';
import { NTFS_WORKER_SOURCE } from './ntfs-worker.js';
import { entry, type GuestFilesystem, type GuestNode } from './types.js';

/**
 * NTFS through the `ntfs` crate compiled to WebAssembly (decision 0062), one worker thread per open volume and at
 * most `ntfsWorkers` at once. The module is the committed artifact, whose SHA-256 is checked before it is compiled;
 * each worker runs with a bounded JavaScript heap and a WebAssembly memory of at most `maxMemoryPages`, and is counted
 * against the global memory budget for as long as it lives. A call that does not return in `callTimeoutMs` ends the
 * worker, and the volume is opened again on the next request.
 *
 * Listed: files and directories of the unnamed namespaces (DOS 8.3 duplicates are skipped), with the root's system
 * files ($MFT and the other records below 24) and its `.` left out. Reparse points (junctions, symbolic links) are
 * shown as links and never followed; compressed and encrypted files are listed and not read; named streams are
 * counted, not shown.
 */

export interface NtfsHandle {
  record: number;
  sequence: number;
  directory: boolean;
  root?: boolean;
}

interface WasmDataFacts {
  sizeBytes: number | null;
  resident: boolean;
  compressed: boolean;
  encrypted: boolean;
  sparse: boolean;
  namedStreams: number;
}

interface WasmEntry {
  name: string;
  nameLossy: boolean;
  record: number;
  sequence: number;
  directory: boolean;
  attributes: number;
  created: number;
  modified: number;
  accessed: number;
  data: WasmDataFacts | null;
  indexSizeBytes: number;
  hardLinks: number | null;
}

interface WasmVolume {
  clusterSize: number;
  fileRecordSize: number;
  sectorSize: number;
  serialNumber: string;
  sizeBytes: number;
  version: string;
  label: string | null;
  labelLossy: boolean;
  flags: number;
  rootRecord: number;
  rootSequence: number;
}

interface WasmStat {
  directory: boolean;
  attributes: number;
  created: number;
  modified: number;
  accessed: number;
  hardLinks: number;
  data: WasmDataFacts | null;
}

const ATTRIBUTE_NAMES: Array<[number, string]> = [
  [0x0001, 'read-only'],
  [0x0002, 'hidden'],
  [0x0004, 'system'],
  [0x0020, 'archive'],
  [0x0100, 'temporary'],
  [0x0200, 'sparse'],
  [0x0400, 'reparse-point'],
  [0x0800, 'compressed'],
  [0x1000, 'offline'],
  [0x2000, 'not-indexed'],
  [0x4000, 'encrypted'],
];
const REPARSE = 0x0400;
const COMPRESSED = 0x0800;
const ENCRYPTED = 0x4000;
/** Records below this are NTFS's own ($MFT, $Bitmap, $Extend and those reserved for them). */
const FIRST_USER_RECORD = 24;
/** A listing this small is read again from each file's own record, for exact sizes. */
const EXACT_LISTING_MAX = 1000;
const FILETIME_EPOCH_MS = 11_644_473_600_000;
const SHARED_BYTES = 1024 * 1024;

function ntTime(value: number): string | null {
  if (!value) return null;
  const ms = Math.floor(value / 10_000) - FILETIME_EPOCH_MS;
  if (!Number.isFinite(ms) || ms < -62_135_596_800_000 || ms > 253_402_300_799_000) return null;
  return new Date(ms).toISOString();
}

const attributeList = (bits: number) =>
  ATTRIBUTE_NAMES.filter(([bit]) => bits & bit).map(([, name]) => name);

/** A compiled module; the API has no DOM types, and passes it to the worker only. */
type WasmModule = object;
const wasm = (
  globalThis as unknown as { WebAssembly: { Module: new (bytes: Uint8Array) => WasmModule } }
).WebAssembly;
let compiled: WasmModule | null = null;

/** The verified module, compiled once. Any other file than the one recorded is refused. */
export function ntfsModule(): WasmModule {
  if (compiled) return compiled;
  const bytes = readFileSync(new URL('../../../wasm/ntfs-reader.wasm', import.meta.url));
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (bytes.length !== NTFS_WASM.sizeBytes || sha256 !== NTFS_WASM.sha256) {
    throw new DiskError('disk_worker_failed', 'The NTFS reader is not the recorded artifact');
  }
  const module = new wasm.Module(bytes);
  compiled = module;
  return module;
}

/**
 * One worker's slot and memory reservation. Both belong to the worker thread for as long as it exists: `retire` marks
 * a worker being stopped (it still holds both), and `release`, called once its thread has really exited, frees both,
 * exactly once (M5.1, finding M5-03 of the independent M5 review: they used to be freed as soon as the worker was told
 * to stop, so that a replacement could start while the old thread still ran and held its memory).
 */
export interface NtfsWorkerSlot {
  readonly reservation: Reservation;
  retire(): void;
  release(): void;
}

/**
 * Slots for NTFS workers across the process. A volume that cannot get one is refused, not queued: when every slot is
 * held, it waits only for a worker already being stopped, or for one it stops itself by closing an idle volume
 * elsewhere, and only until that worker's thread has exited (or its own request ends).
 */
export class NtfsWorkers {
  private live = 0;
  private retiringCount = 0;
  private readonly waiting = new Set<() => void>();

  constructor(
    private readonly policy: DiskPolicy,
    private readonly memory: MemoryBudget,
    /** Stops a worker by closing an idle volume elsewhere; says whether it did. */
    private readonly evictIdle: () => boolean = () => false,
  ) {}

  /** Workers whose threads exist, those being stopped included. */
  get count(): number {
    return this.live;
  }

  /** Workers told to stop whose threads have not exited yet. */
  get retiring(): number {
    return this.retiringCount;
  }

  async acquire(signal: AbortSignal): Promise<NtfsWorkerSlot> {
    while (this.live >= this.policy.ntfsWorkers) {
      signal.throwIfAborted();
      // A slot will be free once a worker being stopped has exited: one already stopping, or one stopped now.
      if (this.retiringCount === 0) this.evictIdle();
      if (this.retiringCount === 0) {
        throw new DiskError('disk_busy', 'Every NTFS worker is in use');
      }
      await this.exited(signal);
    }
    const reservation = this.memory.reserve(this.policy.ntfs.reservationBytes);
    this.live += 1;
    let retired = false;
    let released = false;
    return {
      reservation,
      retire: () => {
        if (retired || released) return;
        retired = true;
        this.retiringCount += 1;
      },
      release: () => {
        if (released) return;
        released = true;
        if (retired) this.retiringCount -= 1;
        this.live -= 1;
        reservation.release();
        for (const wake of [...this.waiting]) wake();
      },
    };
  }

  /** Waits for the next worker thread to exit, or for `signal`. */
  private exited(signal: AbortSignal): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const done = () => {
        this.waiting.delete(done);
        signal.removeEventListener('abort', onAbort);
        resolve();
      };
      const onAbort = () => {
        this.waiting.delete(done);
        reject(signal.reason ?? new Error('Cancelled'));
      };
      this.waiting.add(done);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }
}

interface Pending {
  /** The call this answers: a result for another call (one given up on) is never taken for it. */
  id: number;
  resolve: (value: { status: number; json: string; data: ArrayBuffer | null }) => void;
  reject: (error: unknown) => void;
}

/** One worker and its volume. Calls are serialized: the module reads one volume, one call at a time. */
class NtfsWorker {
  private readonly worker: Worker;
  private readonly control = new SharedArrayBuffer(8);
  private readonly words = new Int32Array(this.control);
  private readonly data = new SharedArrayBuffer(SHARED_BYTES);
  private readonly bytes = new Uint8Array(this.data);
  private context: ReadContext | null = null;
  /** The first failure of a host read during the current call: what the call fails with. */
  private readFailure: unknown = null;
  private pending: Pending | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private nextId = 1;
  private dead: unknown = null;

  constructor(
    private readonly volume: ByteSource,
    private readonly policy: DiskPolicy,
    private readonly slot: NtfsWorkerSlot,
  ) {
    this.worker = new Worker(NTFS_WORKER_SOURCE, {
      eval: true,
      workerData: {
        module: ntfsModule(),
        control: this.control,
        data: this.data,
        initialPages: 32,
        maximumPages: policy.ntfs.maxMemoryPages,
        readTimeoutMs: policy.ntfs.callTimeoutMs,
      },
      resourceLimits: {
        maxOldGenerationSizeMb: policy.ntfs.heapMb,
        maxYoungGenerationSizeMb: 8,
        codeRangeSizeMb: 16,
        stackSizeMb: 4,
      },
      stdout: true,
      stderr: true,
    });
    // Nothing the worker prints is guest data the server wants in its logs.
    this.worker.stdout.resume();
    this.worker.stderr.resume();
    this.worker.on('message', (message: { type: string; [key: string]: unknown }) => {
      if (message.type === 'read')
        void this.hostRead(message.offset as number, message.length as number);
      else if (message.type === 'result') {
        const pending = this.pending;
        if (!pending || pending.id !== message.id) return;
        this.pending = null;
        pending.resolve({
          status: message.status as number,
          json: message.json as string,
          data: (message.data as ArrayBuffer | null) ?? null,
        });
      }
    });
    const fail = (error: unknown) => {
      if (!this.dead) this.dead = error;
      this.slot.retire();
      const pending = this.pending;
      this.pending = null;
      pending?.reject(new DiskError('disk_worker_failed', 'The NTFS worker stopped'));
    };
    // An uncaught error in the worker is followed by its exit: only the exit frees the slot and the memory.
    this.worker.on('error', fail);
    this.worker.on('exit', () => {
      fail(new Error('exit'));
      this.slot.release();
    });
  }

  get alive(): boolean {
    return this.dead === null;
  }

  private answer(got: number): void {
    Atomics.store(this.words, 1, got);
    Atomics.store(this.words, 0, 2);
    Atomics.notify(this.words, 0);
  }

  private async hostRead(offset: number, length: number): Promise<void> {
    const context = this.context;
    try {
      if (!context) throw new DiskError('disk_worker_failed', 'A read outside a call');
      if (length > SHARED_BYTES) throw new DiskError('filesystem_malformed', 'A read too large');
      const end = Math.min(this.volume.sizeBytes, offset + length);
      checkRange(this.volume.sizeBytes, offset, end - offset, 'filesystem_malformed');
      const piece = await this.volume.read(offset, end - offset, context);
      this.bytes.set(piece, 0);
      this.answer(piece.length);
    } catch (error) {
      this.readFailure ??= error;
      this.answer(-1);
    }
  }

  /** One call, after those before it. The context's signal ends the wait (and, past the deadline, the worker). */
  call(name: string, args: Array<number | boolean>, context: ReadContext) {
    const run = this.queue.then(() => this.run(name, args, context));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private run(name: string, args: Array<number | boolean>, context: ReadContext) {
    if (this.dead)
      return Promise.reject(new DiskError('disk_worker_failed', 'The NTFS worker stopped'));
    // A request given up on while its call waited behind others: the call is not sent at all. Sent, it would keep
    // the worker busy after the queue had moved on, and its promise would have no one to fail to.
    if (context.signal.aborted)
      return Promise.reject(context.signal.reason ?? new Error('Cancelled'));
    this.context = context;
    this.readFailure = null;
    const id = this.nextId++;
    const result = new Promise<{ status: number; json: string; data: ArrayBuffer | null }>(
      (resolve, reject) => {
        this.pending = { id, resolve, reject };
      },
    );
    // Observed here too: when the worker stops after the caller has stopped waiting, its failure is expected.
    result.catch(() => undefined);
    this.worker.postMessage({ type: 'call', id, name, args });
    const timer = setTimeout(() => this.terminate(), this.policy.ntfs.callTimeoutMs);
    timer.unref();
    const onAbort = () => {
      // The module cannot be interrupted between host reads; a call given up on is ended with its worker.
      this.terminate();
    };
    context.signal.addEventListener('abort', onAbort, { once: true });
    return raceAbort(result, context.signal)
      .then((value) => {
        const failure = this.readFailure;
        if (value.status !== 0) {
          if (failure) throw failure;
          throw ntfsFailure(value.json);
        }
        return value;
      })
      .finally(() => {
        clearTimeout(timer);
        context.signal.removeEventListener('abort', onAbort);
        this.context = null;
      });
  }

  /** Stops the worker. It is never used again; its slot and memory stay held until its thread has exited. */
  terminate(): void {
    if (!this.dead) this.dead = new Error('terminated');
    this.slot.retire();
    // The exit event follows (and releases the slot); the promise itself carries nothing more.
    this.worker.terminate().catch(() => undefined);
  }
}

function ntfsFailure(json: string): DiskError {
  let code: string;
  try {
    code = (JSON.parse(json) as { error?: { code?: string } }).error?.code ?? 'malformed';
  } catch {
    // An unreadable failure is a failed worker.
    return new DiskError('disk_worker_failed', 'An unreadable NTFS failure');
  }
  switch (code) {
    case 'not_directory':
      return new DiskError('guest_entry_not_directory');
    case 'not_file':
      return new DiskError('guest_entry_not_file');
    case 'stale_reference':
      return new DiskError('guest_entry_not_found', 'A record reused since it was listed');
    case 'unsupported_compressed':
    case 'unsupported_encrypted':
    case 'unsupported_reparse':
    case 'no_data':
      return new DiskError('guest_entry_unsupported');
    case 'limit':
      return new DiskError('guest_directory_too_large');
    case 'io':
      return new DiskError('disk_worker_failed', 'A host read failed');
    case 'malformed':
      return new DiskError('filesystem_malformed', 'The NTFS reader found damaged structures');
    default:
      return new DiskError('disk_worker_failed', 'An unexpected NTFS failure');
  }
}

export class NtfsFilesystem implements GuestFilesystem<NtfsHandle> {
  readonly type = 'ntfs' as const;
  readonly label: string | null;
  readonly facts: DiskFact[];
  readonly weightBytes = 0;
  private closed = false;

  private constructor(
    private readonly worker: NtfsWorker,
    private readonly info: WasmVolume,
    private readonly policy: DiskPolicy,
  ) {
    this.label = info.label && !info.labelLossy ? info.label : null;
    const serial = info.serialNumber.slice(-8);
    this.facts = [
      { label: 'Filesystem', value: `NTFS ${info.version}` },
      { label: 'Cluster size', value: `${info.clusterSize} bytes` },
      { label: 'File record size', value: `${info.fileRecordSize} bytes` },
      ...(this.label ? [{ label: 'Volume label', value: this.label }] : []),
      { label: 'Serial number', value: `${serial.slice(0, 4)}-${serial.slice(4)}` },
      ...(info.flags & 1
        ? [{ label: 'Note', value: 'The volume is marked dirty (a check is due).' }]
        : []),
    ];
  }

  static async open(
    volume: ByteSource,
    context: ReadContext,
    policy: DiskPolicy,
    workers: NtfsWorkers,
  ): Promise<NtfsFilesystem> {
    const slot = await workers.acquire(context.signal);
    let worker: NtfsWorker;
    try {
      worker = new NtfsWorker(volume, policy, slot);
    } catch (error) {
      // No thread was started: nothing holds the slot.
      slot.release();
      throw error;
    }
    try {
      const result = await worker.call('open', [volume.sizeBytes], context);
      const info = JSON.parse(result.json) as WasmVolume;
      return new NtfsFilesystem(worker, info, policy);
    } catch (error) {
      // Its slot and memory are freed when its thread has exited.
      worker.terminate();
      throw error;
    }
  }

  get alive(): boolean {
    return !this.closed && this.worker.alive;
  }

  root(): NtfsHandle {
    return {
      record: this.info.rootRecord,
      sequence: this.info.rootSequence,
      directory: true,
      root: true,
    };
  }

  key(handle: NtfsHandle): string {
    return `r${handle.record}.${handle.sequence}`;
  }

  private node(item: WasmEntry, exact: boolean): GuestNode<NtfsHandle> {
    const bits = item.attributes;
    const reparse = (bits & REPARSE) !== 0;
    const data = item.data;
    const compressed = (bits & COMPRESSED) !== 0 || data?.compressed === true;
    const encrypted = (bits & ENCRYPTED) !== 0 || data?.encrypted === true;
    const usable = !item.nameLossy && guestSegmentProblem(item.name) === null;
    const directory = item.directory && !reparse;
    const unsupported = !usable
      ? 'guest_name_unusable'
      : reparse
        ? 'guest_entry_unsupported'
        : !directory && (compressed || encrypted)
          ? 'guest_entry_unsupported'
          : null;
    const size = directory || reparse ? null : exact && data ? data.sizeBytes : item.indexSizeBytes;
    return {
      entry: entry({
        name: item.name,
        type: reparse ? 'link' : directory ? 'directory' : 'file',
        sizeBytes: size,
        sizeExact: exact && data !== null,
        modifiedAt: ntTime(item.modified),
        createdAt: ntTime(item.created),
        accessedAt: ntTime(item.accessed),
        attributes: attributeList(bits),
        readable: unsupported === null,
        unsupported,
      }),
      handle: { record: item.record, sequence: item.sequence, directory },
    };
  }

  async list(directory: NtfsHandle, context: ReadContext): Promise<GuestNode<NtfsHandle>[]> {
    const max = this.policy.maxDirectoryEntries;
    const loose = await this.worker.call(
      'list',
      [directory.record, directory.sequence, max, false],
      context,
    );
    let listing = JSON.parse(loose.json) as { entries: WasmEntry[] };
    let exact = false;
    if (listing.entries.length <= EXACT_LISTING_MAX) {
      const strict = await this.worker.call(
        'list',
        [directory.record, directory.sequence, max, true],
        context,
      );
      listing = JSON.parse(strict.json) as { entries: WasmEntry[] };
      exact = true;
    }
    return listing.entries
      .filter((item) => !(directory.root && (item.record < FIRST_USER_RECORD || item.name === '.')))
      .map((item) => this.node(item, exact));
  }

  async read(
    file: GuestNode<NtfsHandle>,
    offset: number,
    length: number,
    context: ReadContext,
  ): Promise<Buffer> {
    if (length === 0) return Buffer.alloc(0);
    const out: Buffer[] = [];
    for (let done = 0; done < length;) {
      const take = Math.min(length - done, SHARED_BYTES);
      const result = await this.worker.call(
        'read',
        [file.handle.record, file.handle.sequence, offset + done, take],
        context,
      );
      const got = (JSON.parse(result.json) as { bytes: number }).bytes;
      if (!result.data || got !== take) {
        throw new DiskError('filesystem_malformed', 'A file shorter than its size');
      }
      out.push(Buffer.from(result.data, 0, got));
      done += got;
    }
    return out.length === 1 ? out[0]! : Buffer.concat(out, length);
  }

  async details(
    node: GuestNode<NtfsHandle>,
    context: ReadContext,
  ): Promise<{ entry: GuestEntry; facts: DiskFact[] }> {
    const result = await this.worker.call(
      'stat',
      [node.handle.record, node.handle.sequence],
      context,
    );
    const stat = JSON.parse(result.json) as WasmStat;
    const refreshed = this.node(
      {
        name: node.entry.name,
        nameLossy: false,
        record: node.handle.record,
        sequence: node.handle.sequence,
        directory: stat.directory,
        attributes: stat.attributes,
        created: stat.created,
        modified: stat.modified,
        accessed: stat.accessed,
        data: stat.data,
        indexSizeBytes: node.entry.sizeBytes ?? 0,
        hardLinks: stat.hardLinks,
      },
      true,
    );
    const facts: DiskFact[] = [
      { label: 'MFT record', value: String(node.handle.record) },
      { label: 'Hard links', value: String(stat.hardLinks) },
    ];
    if (stat.data) {
      facts.push({
        label: 'Data',
        value: stat.data.resident ? 'resident (in the file record)' : 'non-resident',
      });
      if (stat.data.sparse) facts.push({ label: 'Sparse', value: 'yes' });
      if (stat.data.namedStreams > 0) {
        facts.push({ label: 'Named streams', value: `${stat.data.namedStreams} (not shown)` });
      }
    }
    return { entry: refreshed.entry, facts };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    // The worker's slot and memory stay held until its thread has exited (M5-03).
    this.worker.terminate();
  }
}

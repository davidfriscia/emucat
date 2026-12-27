import {
  BROWSER_PERSISTENT_IMAGE_BYTES,
  browserRawNvramTargetSchema,
  PCX86_RAW_NVRAM_CODEC,
  sameNvramTarget,
  verifyWorkbenchNvram,
  workbenchNvramReceiptSchema,
  workbenchNvramRevisionSchema,
  workbenchNvramSaveSchema,
  type WorkbenchNvramSave,
  type WorkbenchNvramTarget,
  canonicalPcx86Json,
  persistentMediaSchema,
  pcx86GeometrySchema,
  type PersistentMedia,
} from '@emucat/contracts';
import { z } from 'zod';
import { geometryBytes } from './adapter';

const ROOT = 'emucat-browser-media-v1';
const RAW_NVRAM_ROOT = 'emucat-browser-raw-nvram-v1';
const MAX_MEDIA = 256;
const MAX_RAW_NVRAM = 64;
const MAX_MANIFEST_BYTES = 4096;
const MAX_LEDGER_CHARS = 1024 * 1024;
const MAX_NVRAM_MANIFEST_BYTES = 1024;
export const MAX_LOCAL_IMAGE_BYTES = BROWSER_PERSISTENT_IMAGE_BYTES;
type Pcx86Geometry = z.infer<typeof pcx86GeometrySchema>;
const uuid = z.uuid();
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const revisionSchema = z.strictObject({
  revision: uuid,
  generation: z.number().int().positive(),
  slot: z.union([z.literal('a'), z.literal('b')]),
  sha256: digest,
  manifestDigest: digest,
  deleted: z.boolean(),
});
const recordSchema = z.strictObject({
  current: revisionSchema.nullable(),
  previous: revisionSchema.nullable(),
  pending: revisionSchema.nullable(),
});
const ledgerSchema = z.record(
  z.string().regex(/^(?:(?:hd|fd|nv)-[0-9a-f-]{36}|nv2-[0-9a-f-]{36}-[a-f0-9]{64})$/),
  recordSchema,
);
const rawNvramLedgerSchema = z.record(
  z.string().regex(/^nvraw-[0-9a-f-]{36}-[a-f0-9]{64}$/),
  recordSchema,
);
const nvramKey = (target: WorkbenchNvramTarget) =>
  target.codec === PCX86_RAW_NVRAM_CODEC
    ? `nvraw-${uuid.parse(target.vmId)}-${browserRawNvramTargetSchema.parse(target).definitionDigest}`
    : target.definitionVersion === 2
      ? `nv2-${uuid.parse(target.vmId)}-${target.definitionDigest}`
      : `nv-${uuid.parse(target.vmId)}`;
const manifestSchema = revisionSchema.omit({ manifestDigest: true }).extend({
  version: z.literal(1),
  media: persistentMediaSchema,
  size: z.number().int().nonnegative().max(MAX_LOCAL_IMAGE_BYTES),
});
const nvramManifestSchema = z.strictObject({
  version: z.literal(1),
  revision: uuid,
  save: workbenchNvramSaveSchema,
});

export type LocalMedia = PersistentMedia;
export type PersonalFloppy = Extract<LocalMedia, { kind: 'personal-floppy' }>;
type Revision = z.infer<typeof revisionSchema>;
type RecordState = z.infer<typeof recordSchema>;
type Ledger = z.infer<typeof ledgerSchema>;
type Manifest = z.infer<typeof manifestSchema>;
export type LocalDiscovery =
  | { state: 'absent'; revision: string | null }
  | { state: 'available'; media: LocalMedia; revision: string; sha256: string; bytes: ArrayBuffer }
  | {
      state: 'unavailable';
      reason: string;
      knownRevision?: string;
      recoveryRevision?: string;
      canDiscardFirstAttempt?: boolean;
    };

export class LocalMediaError extends Error {
  constructor(
    readonly code: 'unsupported' | 'unavailable' | 'conflict' | 'invalid' | 'quota' | 'unknown',
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

export class LocalNvramInterrupted extends LocalMediaError {
  constructor(
    readonly revision: string,
    cause: unknown,
  ) {
    super('unknown', 'An interrupted Local NVRAM save could not be verified.', { cause });
  }
}

type Key =
  | Pick<Extract<LocalMedia, { kind: 'hard-disk' }>, 'kind' | 'vmId' | 'slot'>
  | Pick<PersonalFloppy, 'kind' | 'id'>;

const empty = (): RecordState => ({ current: null, previous: null, pending: null });
const keyOf = (media: Key) =>
  media.kind === 'hard-disk' ? `hd-${uuid.parse(media.vmId)}` : `fd-${uuid.parse(media.id)}`;
const unavailable = (message: string, cause?: unknown) =>
  new LocalMediaError('unavailable', message, { cause });
const missing = (error: unknown) => error instanceof DOMException && error.name === 'NotFoundError';
const sameGeometry = (a: Pcx86Geometry, b: Pcx86Geometry) =>
  a.every((value, index) => value === b[index]);
const sameBinding = (actual: LocalMedia, expected: LocalMedia) =>
  keyOf(actual) === keyOf(expected) &&
  sameGeometry(actual.chs, expected.chs) &&
  (actual.kind === 'hard-disk'
    ? expected.kind === 'hard-disk' && actual.binding === expected.binding
    : expected.kind === 'personal-floppy' &&
      canonicalPcx86Json(actual.provenance) === canonicalPcx86Json(expected.provenance));

export async function mediaDigest(bytes: ArrayBuffer): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('');
}
const manifestDigest = (text: string) => mediaDigest(new TextEncoder().encode(text).buffer);
const replaceableBuffer = (bytes: ArrayBuffer) => 'resizable' in bytes && bytes.resizable === true;

async function openDirectory(parent: FileSystemDirectoryHandle, name: string) {
  try {
    return await parent.getDirectoryHandle(name);
  } catch (error) {
    if (missing(error)) return null;
    throw error;
  }
}

async function write(
  dir: FileSystemDirectoryHandle,
  name: string,
  data: string | ArrayBuffer,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const handle = await dir.getFileHandle(name, { create: true });
  const stream = await handle.createWritable();
  try {
    await stream.write(data);
    signal?.throwIfAborted();
  } catch (error) {
    await stream.abort(error);
    throw error;
  }
  await stream.close();
}

async function read(
  dir: FileSystemDirectoryHandle,
  key: string,
  receipt: Revision,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const file = await (await dir.getFileHandle(`${receipt.slot}.json`)).getFile();
  if (file.size > MAX_MANIFEST_BYTES) throw unavailable('The local manifest exceeds its bounds.');
  const text = await file.text();
  if ((await manifestDigest(text)) !== receipt.manifestDigest)
    throw unavailable('The local metadata did not pass SHA-256 verification.');
  const value = manifestSchema.parse(JSON.parse(text));
  if (
    value.revision !== receipt.revision ||
    value.generation !== receipt.generation ||
    value.slot !== receipt.slot ||
    value.sha256 !== receipt.sha256 ||
    value.deleted !== receipt.deleted ||
    keyOf(value.media) !== key ||
    (value.deleted ? value.size !== 0 : value.size !== geometryBytes(value.media.chs))
  )
    throw unavailable('The local manifest does not match the recorded media revision.');
  let bytes = new ArrayBuffer(0);
  if (!value.deleted) {
    const data = await (await dir.getFileHandle(`${receipt.slot}.raw`)).getFile();
    if (data.size !== value.size) throw unavailable('The local image has an unexpected size.');
    bytes = await data.arrayBuffer();
  }
  if ((await mediaDigest(bytes)) !== value.sha256)
    throw unavailable('The local image did not pass SHA-256 verification.');
  signal?.throwIfAborted();
  return { value, bytes };
}

/**
 * The small external ledger records intent and expected revisions, never image bytes. If OPFS
 * disappears while the ledger survives, a known disk is unavailable, not a first-use disk.
 */
export class LocalMediaRepository {
  private readonly namespace: string;

  constructor(deploymentId: string, accountId: string) {
    this.namespace = `${uuid.parse(deploymentId)}-${uuid.parse(accountId)}`;
  }

  private get ledgerKey() {
    return `${ROOT}:${this.namespace}`;
  }

  private ledgerId(raw: boolean) {
    return raw ? `${RAW_NVRAM_ROOT}:${this.namespace}` : this.ledgerKey;
  }

  get canWrite() {
    return (
      globalThis.isSecureContext &&
      typeof navigator.storage?.getDirectory === 'function' &&
      typeof navigator.locks?.request === 'function' &&
      typeof globalThis.FileSystemFileHandle?.prototype.createWritable === 'function' &&
      !!globalThis.crypto?.subtle &&
      typeof crypto.randomUUID === 'function'
    );
  }

  private ledger(raw = false): Ledger {
    const text = localStorage.getItem(this.ledgerId(raw));
    if (text === null) return {};
    if (text.length > MAX_LEDGER_CHARS)
      throw unavailable('The local media ledger exceeds its bounds.');
    const result = (raw ? rawNvramLedgerSchema : ledgerSchema).parse(JSON.parse(text));
    if (Object.keys(result).length > (raw ? MAX_RAW_NVRAM : MAX_MEDIA))
      throw unavailable('The local media ledger has too many entries.');
    return result;
  }

  private record(ledger: Ledger, key: string, record: RecordState, raw = false) {
    localStorage.setItem(this.ledgerId(raw), JSON.stringify({ ...ledger, [key]: record }));
    ledger[key] = record;
  }

  private async locked<T>(
    work: (root: FileSystemDirectoryHandle, ledger: Ledger) => Promise<T>,
    signal?: AbortSignal,
    raw = false,
  ): Promise<T> {
    if (
      !globalThis.isSecureContext ||
      typeof navigator.storage?.getDirectory !== 'function' ||
      typeof navigator.locks?.request !== 'function' ||
      !globalThis.crypto?.subtle
    )
      throw new LocalMediaError(
        'unsupported',
        'This browser cannot safely use local media storage.',
      );
    return navigator.locks.request(
      this.ledgerId(raw),
      { mode: 'exclusive', ...(signal ? { signal } : {}) },
      async () => {
        signal?.throwIfAborted();
        return work(await navigator.storage.getDirectory(), this.ledger(raw));
      },
    );
  }

  private async namespaceRoot(root: FileSystemDirectoryHandle, raw = false) {
    const store = await openDirectory(root, raw ? RAW_NVRAM_ROOT : ROOT);
    return store && openDirectory(store, this.namespace);
  }

  private async readNvram(
    dir: FileSystemDirectoryHandle,
    target: WorkbenchNvramTarget,
    receipt: Revision,
  ) {
    const file = await (await dir.getFileHandle(`${receipt.slot}.nvram.json`)).getFile();
    if (file.size > MAX_NVRAM_MANIFEST_BYTES)
      throw unavailable('The Local NVRAM record exceeds its bounds.');
    const text = await file.text();
    if ((await manifestDigest(text)) !== receipt.manifestDigest)
      throw unavailable('The Local NVRAM revision did not pass integrity verification.');
    const { revision, save } = nvramManifestSchema.parse(JSON.parse(text));
    if (revision !== receipt.revision || !sameNvramTarget(target, save.target))
      throw unavailable('The Local NVRAM revision does not match this VM and binding.');
    await verifyWorkbenchNvram(target, save.record);
    return workbenchNvramReceiptSchema.parse({
      target: save.target,
      record: save.record,
      attempt: save.attempt,
      revision,
    });
  }

  discoverNvram(target: WorkbenchNvramTarget, signal?: AbortSignal, reconcilePending = true) {
    const raw = target.codec === PCX86_RAW_NVRAM_CODEC;
    return this.locked(
      async (root, ledger) => {
        const key = nvramKey(target);
        const account = await this.namespaceRoot(root, raw);
        const dir = account && (await openDirectory(account, key));
        const before = ledger[key];
        if (!before && !dir) return null;
        const revision = before?.pending ?? before?.current;
        try {
          if (!revision || !dir)
            throw unavailable('The Local NVRAM directory and ledger disagree.');
          if (before?.pending && !reconcilePending)
            throw unavailable('The legacy Local NVRAM has an interrupted save.');
          const result = await this.readNvram(dir, target, revision);
          if (before?.pending)
            this.record(ledger, key, { current: revision, previous: null, pending: null }, raw);
          return workbenchNvramRevisionSchema.parse({
            target: result.target,
            record: result.record,
            revision: result.revision,
          });
        } catch (error) {
          if (before?.pending) throw new LocalNvramInterrupted(before.pending.revision, error);
          throw error;
        }
      },
      signal,
      raw,
    );
  }

  recoverNvram(target: WorkbenchNvramTarget, expected: string, signal?: AbortSignal) {
    const raw = target.codec === PCX86_RAW_NVRAM_CODEC;
    return this.locked(
      async (root, ledger) => {
        const key = nvramKey(target);
        const before = ledger[key];
        if (before?.pending?.revision !== expected)
          throw new LocalMediaError('conflict', 'The incomplete Local NVRAM revision changed.');
        const account = await this.namespaceRoot(root, raw);
        const dir = account && (await openDirectory(account, key));
        if (dir) {
          const completed = await this.readNvram(dir, target, before.pending).then(
            () => true,
            () => false,
          );
          signal?.throwIfAborted();
          if (completed) {
            this.record(
              ledger,
              key,
              { current: before.pending, previous: null, pending: null },
              raw,
            );
            return;
          }
        }
        if (before.current) {
          if (!dir || before.current.slot === before.pending.slot)
            throw unavailable('The previous Local NVRAM revision cannot be recovered.');
          await this.readNvram(dir, target, before.current);
        }
        if (dir) {
          try {
            await dir.removeEntry(`${before.pending.slot}.nvram.json`);
          } catch (error) {
            if (!missing(error)) throw error;
          }
        }
        if (before.current) {
          this.record(ledger, key, { current: before.current, previous: null, pending: null }, raw);
        } else {
          if (dir) await account?.removeEntry(key);
          delete ledger[key];
          localStorage.setItem(this.ledgerId(raw), JSON.stringify(ledger));
        }
      },
      signal,
      raw,
    );
  }

  async saveNvram(input: WorkbenchNvramSave, signal?: AbortSignal) {
    if (!this.canWrite) throw unavailable('This browser cannot safely write Local NVRAM.');
    const save = workbenchNvramSaveSchema.parse(input);
    const { target } = save;
    const raw = target.codec === PCX86_RAW_NVRAM_CODEC;
    await verifyWorkbenchNvram(target, save.record);
    return this.locked(
      async (root, ledger) => {
        const key = nvramKey(target);
        const before = ledger[key] ?? empty();
        const account = await this.namespaceRoot(root, raw);
        const existing = account && (await openDirectory(account, key));
        if ((before.current && !existing) || (!before.current && !before.pending && existing))
          throw unavailable('The Local NVRAM directory and ledger disagree.');
        const conflict = () =>
          new LocalMediaError('conflict', 'The current Local NVRAM revision changed.');
        if (before.current && existing) {
          const current = await this.readNvram(existing, target, before.current);
          if (current.attempt === save.attempt) {
            const original = canonicalPcx86Json({ version: 1, revision: current.revision, save });
            if ((await manifestDigest(original)) !== before.current.manifestDigest)
              throw conflict();
            return current;
          }
        }
        if ((before.current?.revision ?? null) !== save.expected) throw conflict();
        if (!ledger[key] && Object.keys(ledger).length >= (raw ? MAX_RAW_NVRAM : MAX_MEDIA))
          throw unavailable('The local media repository has reached its entry limit.');

        const revision = before.pending?.revision ?? crypto.randomUUID();
        const text = canonicalPcx86Json({ version: 1, revision, save });
        if (text.length > MAX_NVRAM_MANIFEST_BYTES)
          throw unavailable('The Local NVRAM record exceeds its bounds.');
        const digest = await manifestDigest(text);
        if (before.pending && before.pending.manifestDigest !== digest)
          throw new LocalMediaError(
            'unknown',
            'An interrupted Local NVRAM save must be retried first.',
          );
        const next: Revision = {
          revision,
          generation: (before.current?.generation ?? 0) + 1,
          slot: before.current?.slot === 'a' ? 'b' : 'a',
          manifestDigest: digest,
          sha256: save.record?.sha256 ?? digest,
          deleted: save.record === null,
        };
        signal?.throwIfAborted();
        this.record(ledger, key, { ...before, pending: next }, raw);
        const namespace =
          account ??
          (await (
            await root.getDirectoryHandle(raw ? RAW_NVRAM_ROOT : ROOT, { create: true })
          ).getDirectoryHandle(this.namespace, { create: true }));
        const dir = existing ?? (await namespace.getDirectoryHandle(key, { create: true }));
        await write(dir, `${next.slot}.nvram.json`, text, signal);
        const receipt = await this.readNvram(dir, target, next);
        this.record(ledger, key, { current: next, previous: null, pending: null }, raw);
        return receipt;
      },
      signal,
      raw,
    );
  }

  private async inspect(
    key: string,
    account: FileSystemDirectoryHandle | null,
    ledger: Ledger,
    signal?: AbortSignal,
  ): Promise<LocalDiscovery> {
    const known = ledger[key];
    const dir = account && (await openDirectory(account, key));
    if (!known && !dir) return { state: 'absent', revision: null };
    try {
      if (!known || !dir) throw unavailable('The local disk directory and ledger disagree.');
      const current = known.pending ?? known.current;
      if (!current) throw unavailable('No verified revision is recorded for this local disk.');
      const { value, bytes } = await read(dir, key, current, signal);
      if (known.pending)
        this.record(ledger, key, {
          current,
          previous: current.deleted ? null : known.current,
          pending: null,
        });
      if (value.deleted) return { state: 'absent', revision: value.revision };
      return {
        state: 'available',
        media: value.media,
        revision: value.revision,
        sha256: value.sha256,
        bytes,
      };
    } catch (error) {
      signal?.throwIfAborted();
      return {
        state: 'unavailable',
        reason: known?.pending
          ? 'An interrupted local operation could not be verified. Retry the same save or recover the previous verified image.'
          : error instanceof LocalMediaError
            ? error.message
            : 'The local media files or metadata could not be verified.',
        ...(known?.current ? { knownRevision: known.current.revision } : {}),
        ...(known?.pending && !known.current ? { canDiscardFirstAttempt: true } : {}),
        ...(() => {
          const previous = known?.pending ? known.current : known?.previous;
          return previous && !previous.deleted ? { recoveryRevision: previous.revision } : {};
        })(),
      };
    }
  }

  async discover(media: LocalMedia | Key, signal?: AbortSignal): Promise<LocalDiscovery> {
    try {
      return await this.locked(async (root, ledger) => {
        const result = await this.inspect(
          keyOf(media),
          await this.namespaceRoot(root),
          ledger,
          signal,
        );
        if (result.state === 'available' && 'chs' in media && !sameBinding(result.media, media))
          return {
            state: 'unavailable',
            reason: 'The saved disk does not match this hardware binding and geometry.',
            knownRevision: result.revision,
          };
        return result;
      }, signal);
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof LocalMediaError && error.code === 'unsupported') {
        try {
          const ledger = this.ledger();
          const known = ledger[keyOf(media)];
          if (known?.current)
            return {
              state: 'unavailable',
              reason: error.message,
              knownRevision: known.current.revision,
            };
          if (!Object.keys(ledger).length)
            return {
              state: 'unavailable',
              reason:
                'No prior Local media use was recorded, and this browser cannot verify its storage.',
            };
        } catch {
          return {
            state: 'unavailable',
            reason: 'Browser capabilities and local usage could not be verified.',
          };
        }
      }
      return {
        state: 'unavailable',
        reason:
          error instanceof LocalMediaError ? error.message : 'Local storage could not be accessed.',
      };
    }
  }

  list(signal?: AbortSignal) {
    return this.locked(async (root, ledger) => {
      const account = await this.namespaceRoot(root);
      const keys = new Set(Object.keys(ledger).filter((key) => key.startsWith('fd-')));
      if (account) {
        let directories = 0;
        for await (const [key] of account.entries()) {
          signal?.throwIfAborted();
          if (++directories > MAX_MEDIA || (keys.size >= MAX_MEDIA && !keys.has(key)))
            throw unavailable('The local media repository exceeds its bounds.');
          if (key.startsWith('fd-')) keys.add(key);
        }
      }
      const rows = [];
      for (const key of keys) {
        const result = await this.inspect(key, account, ledger, signal);
        if (result.state === 'available') {
          const { media, revision, sha256 } = result;
          if (media.kind !== 'personal-floppy')
            throw unavailable('Invalid personal floppy identity.');
          rows.push({ state: result.state, media, revision, sha256 } as const);
        } else if (result.state === 'unavailable') {
          rows.push({ ...result, id: key.slice(3) });
        }
      }
      return rows;
    }, signal);
  }

  save(
    media: LocalMedia,
    bytes: ArrayBuffer,
    expectedRevision: string | null,
    signal?: AbortSignal,
  ) {
    return this.publish(media, bytes, expectedRevision, false, signal);
  }

  private leaseKey(id: string) {
    return `${this.ledgerKey}:active:${uuid.parse(id)}`;
  }

  holdPersonal(id: string, lifetime: AbortSignal): Promise<() => void> {
    if (typeof navigator.locks?.request !== 'function')
      return Promise.reject(new LocalMediaError('unsupported', 'Web Locks are unavailable.'));
    return new Promise((resolve, reject) => {
      void navigator.locks
        .request(this.leaseKey(id), { ifAvailable: true }, async (lock) => {
          lifetime.throwIfAborted();
          if (!lock)
            throw new LocalMediaError(
              'conflict',
              'This personal floppy is already in a writable session.',
            );
          await new Promise<void>((end) => {
            const release = () => {
              lifetime.removeEventListener('abort', release);
              end();
            };
            lifetime.addEventListener('abort', release, { once: true });
            resolve(release);
          });
        })
        .catch(reject);
    });
  }

  async delete(media: PersonalFloppy, expectedRevision: string, signal?: AbortSignal) {
    if (typeof navigator.locks?.request !== 'function')
      throw new LocalMediaError('unsupported', 'Web Locks are unavailable.');
    return navigator.locks.request(this.leaseKey(media.id), { ifAvailable: true }, async (lock) => {
      signal?.throwIfAborted();
      if (!lock)
        throw new LocalMediaError(
          'conflict',
          'This personal floppy is still in an active session.',
        );
      const revision = await this.publish(
        media,
        new ArrayBuffer(0),
        expectedRevision,
        true,
        signal,
      );
      let cleanupPending = false;
      try {
        await this.locked(async (root, ledger) => {
          const key = keyOf(media);
          const current = ledger[key]?.current;
          if (current?.revision !== revision || !current.deleted)
            throw unavailable('The deletion receipt changed before cleanup.');
          const account = await this.namespaceRoot(root);
          const dir = account && (await openDirectory(account, key));
          if (!dir) throw unavailable('The deleted image directory is no longer available.');
          for (const slot of ['a', 'b']) {
            try {
              await dir.removeEntry(`${slot}.raw`);
            } catch (error) {
              if (!missing(error)) throw error;
            }
          }
        }, signal);
      } catch {
        cleanupPending = true;
      }
      return { revision, cleanupPending };
    });
  }

  /** The owner receipt names one VM UUID in this account and deployment, never personal floppies. */
  async deleteVm(vmId: string, signal?: AbortSignal): Promise<void> {
    const id = uuid.parse(vmId);
    if (typeof navigator.locks?.request !== 'function')
      throw new LocalMediaError('unsupported', 'Web Locks are unavailable.');
    await navigator.locks.request(
      `emucat-workbench-lease-${id}`,
      { ifAvailable: true },
      async (lock) => {
        if (!lock)
          throw new LocalMediaError(
            'conflict',
            'Close this VM’s Workbench in the other tab first.',
          );
        for (const raw of [false, true]) {
          await this.locked(
            async (root, ledger) => {
              const account = await this.namespaceRoot(root, raw);
              const keys = Object.keys(ledger).filter((key) =>
                raw
                  ? key.startsWith(`nvraw-${id}-`)
                  : key === `nv-${id}` || key.startsWith(`nv2-${id}-`),
              );
              if (!raw) keys.push(`hd-${id}`);
              for (const key of keys) {
                signal?.throwIfAborted();
                try {
                  await account?.removeEntry(key, { recursive: true });
                } catch (error) {
                  if (!missing(error)) throw error;
                }
                delete ledger[key];
              }
              localStorage.setItem(this.ledgerId(raw), JSON.stringify(ledger));
            },
            signal,
            raw,
          );
        }
      },
    );
  }

  private async publish(
    input: LocalMedia,
    bytes: ArrayBuffer,
    expected: string | null,
    deleted: boolean,
    signal?: AbortSignal,
  ) {
    if (!this.canWrite)
      throw new LocalMediaError('unsupported', 'This browser cannot safely write local images.');
    const media = persistentMediaSchema.parse(input);
    const key = keyOf(media);
    if (
      replaceableBuffer(bytes) ||
      bytes.byteLength > MAX_LOCAL_IMAGE_BYTES ||
      (!deleted && bytes.byteLength !== geometryBytes(media.chs))
    )
      throw new LocalMediaError('invalid', 'The image does not match its exact RAW geometry.');
    const sha256 = await mediaDigest(bytes);
    try {
      return await this.locked(async (root, ledger) => {
        const before = ledger[key] ?? empty();
        const account = await this.namespaceRoot(root);
        const dir = account && (await openDirectory(account, key));
        if ((!before.current && !before.pending && dir) || (before.current && !dir))
          throw unavailable('The local disk directory and ledger disagree.');
        if (before.pending && dir) {
          const result = await this.inspect(key, account, ledger, signal);
          if (result.state !== 'unavailable') {
            const { value } = await read(dir, key, before.pending, signal);
            if (
              (before.current?.revision ?? null) === expected &&
              value.sha256 === sha256 &&
              value.deleted === deleted &&
              canonicalPcx86Json(value.media) === canonicalPcx86Json(media)
            )
              return value.revision;
            throw new LocalMediaError('conflict', 'A different local operation already committed.');
          }
        }
        const sameRevision = (before.current?.revision ?? null) === expected;
        if (before.current && dir) {
          const { value } = await read(dir, key, before.current, signal);
          if (
            !before.pending &&
            (sameRevision || (before.previous?.revision ?? null) === expected) &&
            deleted === value.deleted &&
            value.sha256 === sha256 &&
            canonicalPcx86Json(value.media) === canonicalPcx86Json(media)
          )
            return value.revision;
          if (!sameBinding(value.media, media) || value.deleted)
            throw new LocalMediaError('conflict', 'The local media identity or binding changed.');
        }
        if (!sameRevision)
          throw new LocalMediaError(
            'conflict',
            'The local revision changed. Review it before retrying.',
          );
        if (!ledger[key] && Object.keys(ledger).length >= MAX_MEDIA)
          throw unavailable('The local media repository has reached its entry limit.');
        const manifest: Manifest = {
          version: 1,
          revision: before.pending?.revision ?? crypto.randomUUID(),
          generation: before.pending?.generation ?? (before.current?.generation ?? 0) + 1,
          slot: before.pending?.slot ?? (before.current?.slot === 'a' ? 'b' : 'a'),
          sha256,
          media,
          size: bytes.byteLength,
          deleted,
        };
        const manifestText = canonicalPcx86Json(manifest);
        const next: Revision = {
          revision: manifest.revision,
          generation: manifest.generation,
          slot: manifest.slot,
          sha256,
          manifestDigest: await manifestDigest(manifestText),
          deleted,
        };
        if (before.pending && before.pending.manifestDigest !== next.manifestDigest)
          throw new LocalMediaError(
            'unknown',
            'An earlier local operation must be recovered first.',
          );
        signal?.throwIfAborted();
        this.record(ledger, key, { ...before, pending: next });
        const target =
          dir ??
          (await (
            account ??
            (await (
              await root.getDirectoryHandle(ROOT, { create: true })
            ).getDirectoryHandle(this.namespace, { create: true }))
          ).getDirectoryHandle(key, { create: true }));
        let publishing = false;
        try {
          if (!deleted) {
            await write(target, `${next.slot}.raw`, bytes, signal);
            const staged = await (await target.getFileHandle(`${next.slot}.raw`)).getFile();
            if (
              staged.size !== manifest.size ||
              (await mediaDigest(await staged.arrayBuffer())) !== sha256
            )
              throw unavailable('The staged image did not pass verification.');
          }
          publishing = true;
          await write(target, `${next.slot}.json`, manifestText, signal);
          await read(target, key, next, signal);
          this.record(ledger, key, {
            current: next,
            previous: deleted ? null : before.current,
            pending: null,
          });
          return next.revision;
        } catch (error) {
          if (publishing)
            throw new LocalMediaError(
              'unknown',
              'The local commit could not be verified. Check storage before retrying.',
              { cause: error },
            );
          throw error;
        }
      }, signal);
    } catch (error) {
      if (error instanceof DOMException && error.name === 'QuotaExceededError')
        throw new LocalMediaError(
          'quota',
          'Local storage quota was exceeded. No new revision was verified.',
          { cause: error },
        );
      if (error instanceof LocalMediaError || signal?.aborted) throw error;
      throw unavailable(
        'The local media operation failed. Existing revisions were not replaced.',
        error,
      );
    }
  }

  recover(media: LocalMedia | Key, revision: string, signal?: AbortSignal) {
    return this.locked(async (root, ledger) => {
      const key = keyOf(media);
      const known = ledger[key];
      const account = await this.namespaceRoot(root);
      const dir = account && (await openDirectory(account, key));
      if (!known || !dir) throw unavailable('No previous media revision can be recovered.');
      const status = await this.inspect(key, account, ledger, signal);
      if (status.state !== 'unavailable')
        throw new LocalMediaError(
          'conflict',
          'The local source changed. Review it before recovering.',
        );
      const previous = known.pending ? known.current : known.previous;
      if (!previous || previous.revision !== revision)
        throw new LocalMediaError('conflict', 'The earlier revision no longer matches.');
      const { value } = await read(dir, key, previous, signal);
      if ('chs' in media && !sameBinding(value.media, media))
        throw unavailable('The earlier revision does not match the hardware binding.');
      if (value.deleted) throw unavailable('A deleted image cannot be recovered.');
      this.record(ledger, key, { current: previous, previous: null, pending: null });
      return previous.revision;
    }, signal);
  }

  discardFirstAttempt(media: Key, signal?: AbortSignal) {
    if (!this.canWrite)
      throw new LocalMediaError(
        'unsupported',
        'This browser cannot safely update local media storage.',
      );
    return this.locked(async (root, ledger) => {
      const key = keyOf(media);
      const known = ledger[key];
      if (!known?.pending || known.current)
        throw new LocalMediaError(
          'conflict',
          'A previous committed revision exists or the attempt changed.',
        );
      const account = await this.namespaceRoot(root);
      const dir = account && (await openDirectory(account, key));
      if (dir) {
        let verified = false;
        try {
          await read(dir, key, known.pending, signal);
          verified = true;
        } catch (error) {
          if (
            !missing(error) &&
            !(error instanceof LocalMediaError) &&
            !(error instanceof z.ZodError) &&
            !(error instanceof SyntaxError)
          )
            throw error;
        }
        if (verified)
          throw new LocalMediaError('conflict', 'The attempt now has a verified result.');
      }
      signal?.throwIfAborted();
      if (account) {
        try {
          await account.removeEntry(key, { recursive: true });
        } catch (error) {
          if (!missing(error)) throw error;
        }
      }
      delete ledger[key];
      localStorage.setItem(this.ledgerKey, JSON.stringify(ledger));
    }, signal);
  }
}

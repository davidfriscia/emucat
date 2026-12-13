import {
  BROWSER_SCREENSHOT_MAX_BYTES,
  PCJS_REFERENCE_BYTES,
  PCJS_REFERENCE_PROFILE,
  type LegacyBrowserWorkbenchLaunch,
} from '@emucat/contracts';
import { z } from 'zod';
import {
  verifyFloppyExports,
  type DriveIndex,
  type Floppy,
  type LegacyMachineInput,
  type WorkbenchAdapter,
  type WorkbenchStatus,
} from './adapter';
import { scanBytes } from './pcx86-input';

const drive = z
  .strictObject({
    id: z.string().min(1).max(80),
    changed: z.boolean(),
    uncertain: z.boolean(),
  })
  .nullable();
const status = z.strictObject({
  state: z.string().min(1).max(32),
  busy: z.boolean(),
  running: z.boolean(),
  aborted: z.boolean(),
  generation: z.number().int().nonnegative(),
  width: z.number().int().min(0).max(4096),
  height: z.number().int().min(0).max(4096),
  mode: z.number().int().min(0).max(255).nullable(),
  leds: z.number().int().min(0).max(7).nullable(),
  drives: z.tuple([drive, drive]),
});
const ready = z.strictObject({
  type: z.literal('pcjs-ready'),
  protocol: z.literal(1),
  adapter: z.literal(1),
  session: z.string(),
  profile: z.literal(PCJS_REFERENCE_PROFILE),
});
const dynamicReady = ready.omit({ profile: true }).extend({
  protocol: z.literal(2),
  adapter: z.literal(2),
});
const response = z.discriminatedUnion('ok', [
  z.strictObject({
    id: z.number().int().positive(),
    session: z.string(),
    ok: z.literal(true),
    result: z.unknown(),
  }),
  z.strictObject({
    id: z.number().int().positive(),
    session: z.string(),
    ok: z.literal(false),
    error: z.string().min(1).max(512),
  }),
]);
const floppyExport = z.strictObject({
  id: z.string().min(1).max(80),
  image: z.instanceof(ArrayBuffer),
});
const capture = status.extend({
  image: z.instanceof(ArrayBuffer).optional(),
  exports: z.array(floppyExport).max(2).optional(),
});
const exchanged = status.extend({ exports: z.array(floppyExport).max(1) });
const toExport = ({ id, image }: z.infer<typeof floppyExport>) => ({ id, bytes: image });
const pngResult = z.union([
  z.strictObject({ png: z.instanceof(Blob) }),
  status.extend({ png: z.instanceof(Blob) }),
]);
const MAX_QUEUED_COMMANDS = 32;
const MAX_QUEUED_SCANS = 24;

export class WorkbenchRefusal extends Error {}

export class PCx86Adapter implements WorkbenchAdapter {
  private readonly iframe = document.createElement('iframe');
  private readonly channel = new MessageChannel();
  private readonly session = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
  private nextId = 0;
  private isClosed = false;
  private queued = 0;
  private serial: Promise<unknown> = Promise.resolve();
  private rejectPending: ((error: Error) => void) | undefined;
  private receive: ((value: unknown) => void) | undefined;
  private readonly connected: Promise<void>;
  private diskSize = 0;
  private bays: readonly (Floppy | null)[] = [];
  private readonly writableFloppies: boolean;

  constructor(
    container: HTMLElement,
    runtime: LegacyBrowserWorkbenchLaunch['runtime'],
    onFault: (error: Error) => void,
  ) {
    this.writableFloppies = runtime.protocol === 2;
    const url = new URL(runtime.url);
    if (url.origin === location.origin)
      throw new Error('The emulator requires a separate runtime origin');
    const fail = (message: string) => {
      if (this.isClosed) return;
      const error = new Error(message);
      this.close(error);
      onFault(error);
    };
    this.connected = new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => fail('The isolated runtime did not connect'), 15_000);
      this.rejectPending = (error) => {
        clearTimeout(timer);
        reject(error);
      };
      this.receive = (message) => {
        const parsed = (runtime.protocol === 2 ? dynamicReady : ready).safeParse(message);
        if (!parsed.success || parsed.data.session !== this.session) {
          fail('The isolated runtime handshake was incompatible');
          return;
        }
        clearTimeout(timer);
        this.rejectPending = undefined;
        this.receive = undefined;
        resolve();
      };
    });
    void this.connected.catch(() => {
      /* The initialize command receives the same failure. */
    });
    this.channel.port1.onmessage = (event: MessageEvent<unknown>) => {
      if (this.receive) this.receive(event.data);
      else fail('The isolated runtime sent an unexpected message');
    };
    this.channel.port1.onmessageerror = () =>
      fail('The isolated runtime message could not be read');
    this.iframe.sandbox.add('allow-scripts', 'allow-same-origin');
    this.iframe.referrerPolicy = 'origin';
    this.iframe.title = 'PCx86 guest display';
    this.iframe.tabIndex = -1;
    let loaded = false;
    this.iframe.addEventListener('load', () => {
      if (this.isClosed) return;
      if (loaded || !this.iframe.contentWindow) {
        fail('The isolated runtime navigated away');
        return;
      }
      loaded = true;
      this.iframe.contentWindow.postMessage(
        { type: 'pcjs-connect', protocol: runtime.protocol, session: this.session },
        url.origin,
        [this.channel.port2],
      );
    });
    this.iframe.src = url.href;
    container.replaceChildren(this.iframe);
  }

  private close(error: Error) {
    this.isClosed = true;
    this.rejectPending?.(error);
    this.rejectPending = undefined;
    this.receive = undefined;
    this.channel.port1.close();
    this.channel.port2.close();
    this.iframe.remove();
  }

  dispose() {
    if (!this.isClosed) this.close(new Error('The runtime frame was closed'));
  }

  private request<T>(
    command: string,
    payload: unknown,
    schema: z.ZodType<T>,
    transfers: Transferable[] = [],
  ): Promise<T> {
    if (this.queued >= (command === 'scan' ? MAX_QUEUED_SCANS : MAX_QUEUED_COMMANDS)) {
      return Promise.reject(new WorkbenchRefusal('The runtime input queue is full'));
    }
    this.queued++;
    const transaction = this.serial
      .then(async () => {
        await this.connected;
        if (this.isClosed || !this.iframe.isConnected)
          throw new Error('The runtime frame is unavailable');
        const id = ++this.nextId;
        return new Promise<T>((resolve, reject) => {
          const finish = () => {
            this.receive = undefined;
            this.rejectPending = undefined;
            clearTimeout(timer);
          };
          const fatal = (error: Error) => {
            finish();
            this.close(error);
            reject(error);
          };
          const timer = window.setTimeout(
            () => fatal(new Error(`The runtime did not acknowledge ${command}`)),
            15_000,
          );
          this.rejectPending = (error) => {
            finish();
            reject(error);
          };
          this.receive = (message) => {
            const parsed = response.safeParse(message);
            if (!parsed.success || parsed.data.id !== id || parsed.data.session !== this.session) {
              fatal(new Error('Invalid or stale runtime response'));
              return;
            }
            finish();
            if (!parsed.data.ok) {
              reject(new WorkbenchRefusal(parsed.data.error));
              return;
            }
            const result = schema.safeParse(parsed.data.result);
            if (!result.success) {
              fatal(new Error(`Invalid runtime result for ${command}`));
              return;
            }
            resolve(result.data);
          };
          try {
            this.channel.port1.postMessage(
              { id, session: this.session, command, payload },
              transfers,
            );
          } catch {
            fatal(new Error('Could not send data to the isolated runtime'));
          }
        });
      })
      .finally(() => {
        this.queued--;
      });
    this.serial = transaction.catch(() => undefined);
    return transaction;
  }

  initialize(input: LegacyMachineInput): Promise<WorkbenchStatus> {
    if (input.bays.some((floppy) => floppy && floppy.capacity !== 360 && floppy.capacity !== 1200))
      throw new WorkbenchRefusal('The floppy selection is unavailable on this runtime');
    if (!this.writableFloppies && input.bays.some((floppy) => floppy && !floppy.readOnly))
      throw new WorkbenchRefusal('Personal floppy mounts are not enabled for ABI 1.');
    this.bays = input.bays;
    const bays = input.bays.map(
      (floppy) =>
        floppy && {
          id: floppy.id,
          capacity: floppy.capacity,
          readOnly: floppy.readOnly,
          bytes: floppy.bytes.slice(0),
        },
    );
    const floppyTransfers = bays.flatMap((floppy) => (floppy ? [floppy.bytes] : []));
    if ('machine' in input) {
      this.diskSize = input.disk?.byteLength ?? 0;
      const firmware = Object.fromEntries(
        Object.entries(input.firmware).map(([role, bytes]) => [role, bytes.slice(0)]),
      );
      const disk = input.disk?.slice(0);
      return this.request(
        'initialize',
        {
          machine: input.machine,
          firmware,
          bays,
          ...(disk ? { disk } : {}),
        },
        status,
        [...Object.values(firmware), ...(disk ? [disk] : []), ...floppyTransfers],
      );
    }
    this.diskSize = PCJS_REFERENCE_BYTES.disk;
    const payload = {
      bios: input.bios.slice(0),
      cga: input.cga.slice(0),
      image: input.image.slice(0),
      bays,
    };
    return this.request('initialize', payload, status, [
      payload.bios,
      payload.cga,
      payload.image,
      ...floppyTransfers,
    ]);
  }
  start() {
    return this.request('start', null, status);
  }
  pause() {
    return this.request('pause', null, status);
  }
  resume() {
    return this.request('resume', null, status);
  }
  reset() {
    return this.request('reset', null, status);
  }
  status() {
    return this.request('status', null, status);
  }

  async keyInput(code: string, down: boolean): Promise<void> {
    const bytes = scanBytes(code, down);
    if (bytes.length) await this.request('scan', bytes, status);
  }
  async releaseAll(): Promise<void> {
    await this.request('releaseAll', null, status);
  }
  async screenshot(): Promise<Blob> {
    const { png } = await this.request('screenshot', null, pngResult);
    if (png.type !== 'image/png' || png.size < 1 || png.size > BROWSER_SCREENSHOT_MAX_BYTES) {
      throw new Error('Invalid runtime PNG size or type');
    }
    return png;
  }
  async exchange(bay: DriveIndex, floppy: Floppy | null) {
    if (
      (bay !== 0 && bay !== 1) ||
      (floppy && floppy.capacity !== 360 && floppy.capacity !== 1200) ||
      (floppy && !floppy.readOnly && !this.writableFloppies)
    )
      throw new WorkbenchRefusal('The floppy selection is unavailable on this runtime');
    const outgoing = this.bays[bay];
    const before = outgoing && !outgoing.readOnly ? (await this.status()).drives[bay] : null;
    const copy = floppy && {
      id: floppy.id,
      capacity: floppy.capacity,
      readOnly: floppy.readOnly,
      bytes: floppy.bytes.slice(0),
    };
    const { exports, ...result } = await this.request(
      'exchange',
      { bay, floppy: copy },
      exchanged,
      copy ? [copy.bytes] : [],
    );
    const rows = exports.map(toExport);
    verifyFloppyExports(rows, [outgoing], [before ?? null], true);
    this.bays = this.bays.map((medium, index) => (index === bay ? floppy : medium));
    return { ...result, ...(rows[0] ? { floppyExport: rows[0] } : {}) };
  }

  async captureStable() {
    const paused = this.bays.some((floppy) => floppy && !floppy.readOnly)
      ? await this.pause()
      : undefined;
    if (paused && (paused.aborted || paused.running || paused.state !== 'paused'))
      throw new Error('The runtime did not pause for writable media capture.');
    const result = await this.request('capture', null, capture);
    if (!result.aborted && result.busy && !result.image && !result.exports)
      return { busy: true, ...(paused ? { paused } : {}) } as const;
    if (
      result.aborted ||
      result.busy ||
      result.running ||
      !result.exports ||
      (this.diskSize === 0 ? Boolean(result.image) : result.image?.byteLength !== this.diskSize)
    ) {
      throw new Error('The runtime did not return a complete stopped disk image');
    }
    const floppies = result.exports.map(toExport);
    verifyFloppyExports(floppies, this.bays, paused?.drives ?? []);
    if (floppies.some(({ bytes }) => bytes === result.image))
      throw new Error('The runtime returned aliased disk images.');
    return { busy: false, floppies, ...(result.image ? { image: result.image } : {}) } as const;
  }
}

import {
  BROWSER_SCREENSHOT_MAX_BYTES,
  browserActiveNvramTarget,
  browserNvramSchema,
  browserNvramTarget,
  browserRawNvramSchema,
  canonicalPcx86Json,
  pcx86GeometrySchema,
  validatePcx86Abi3Initialization,
  verifyPcx86Construction,
  verifyGeneratedConstruction,
  verifyWorkbenchNvram,
  validBrowserOpticalRead,
  PCX86_NVRAM_CODEC,
  PCX86_RAW_NVRAM_CODEC,
  type AnyConstructionBrowserLaunch,
  type Pcx86GeneratedComponent,
} from '@emucat/contracts';
import { z } from 'zod';
import {
  geometryBytes,
  verifyFloppyExports,
  type ConstructionMachineInput,
  type DriveIndex,
  type Floppy,
  type OpticalMedium,
  type WorkbenchAdapter,
  type WorkbenchStatus,
} from './adapter';
import { WorkbenchRefusal } from './pcx86-adapter';
import { Abi3RuntimeRefusal, Abi3Transport } from './pcx86-abi3-transport';
import { constructionScanBytes } from './pcx86-input';

const same = (a: unknown, b: unknown) => canonicalPcx86Json(a) === canonicalPcx86Json(b);
const displaySchema = z.object({
  id: z.string(),
  mode: z.number().nullable(),
  width: z.number(),
  height: z.number(),
  presentationWidth: z.number(),
  presentationHeight: z.number(),
});
const floppySelection = z.object({
  id: z.string(),
  chs: pcx86GeometrySchema,
  readOnly: z.boolean(),
});
const activeStatus = z.object({
  state: z.enum(['ready', 'running', 'paused']),
  running: z.boolean(),
  aborted: z.boolean(),
  busy: z.boolean(),
  leds: z.number().nullable(),
  displays: z.array(displaySchema),
  activeDisplay: z.string().nullable(),
  mouseActive: z.boolean(),
  optical: z.strictObject({ id: z.string().nullable(), reading: z.boolean() }).optional(),
  audio: z.strictObject({ state: z.enum(['running', 'blocked', 'unavailable']) }).optional(),
  floppies: z.array(
    z.object({
      slot: z.string(),
      motor: z.boolean(),
      changed: z.boolean(),
      uncertain: z.boolean(),
      selected: floppySelection.nullable(),
    }),
  ),
});
const captureExport = z.object({
  controller: z.string(),
  slot: z.union([z.literal(0), z.enum(['A', 'B', 'C', 'D'])]),
  id: z.string(),
  chs: pcx86GeometrySchema,
  bytes: z.instanceof(ArrayBuffer),
});
type State = z.infer<typeof activeStatus>['state'];
type Launch = AnyConstructionBrowserLaunch;
type Slots = Launch['media']['floppy']['slots'];
const unexpected = (area: string) => new Error(`The ABI 3 runtime reported unexpected ${area}`);
const opticalRead = z.strictObject({
  id: z.number().int().positive(),
  offset: z.number().int().nonnegative(),
  length: z.number().int().positive(),
});

function serveOptical(medium: OpticalMedium) {
  const { port1, port2 } = new MessageChannel();
  const scope = new AbortController();
  let active: AbortController | undefined;
  let previous = 0;
  const close = () => {
    scope.abort();
    port1.close();
    port2.close();
  };
  port1.onmessage = (event: MessageEvent<unknown>) => {
    const request = opticalRead.safeParse(event.data);
    for (const extra of event.ports) extra.close();
    if (
      !request.success ||
      event.ports.length ||
      request.data.id !== previous + 1 ||
      !validBrowserOpticalRead(medium.size, request.data.offset, request.data.length)
    ) {
      medium.onError(new Error('The optical reader sent an invalid block request.'));
      close();
      return;
    }
    const { id, offset, length } = request.data;
    previous = id;
    active?.abort();
    const current = new AbortController();
    active = current;
    const signal = AbortSignal.any([scope.signal, current.signal, AbortSignal.timeout(7000)]);
    void medium
      .read(offset, length, signal)
      .then((bytes) => {
        if (bytes.byteLength !== length) throw unexpected('optical block length');
        if (!scope.signal.aborted && active === current) port1.postMessage({ id, bytes }, [bytes]);
      })
      .catch((error: unknown) => {
        if (!scope.signal.aborted && active === current) {
          medium.onError(error);
          port1.postMessage({ id, bytes: null });
        }
      })
      .finally(() => {
        if (active === current) active = undefined;
      });
  };
  port1.onmessageerror = () => {
    medium.onError(new Error('The optical reader sent an unreadable block request.'));
    close();
  };
  return { port: port2, close };
}

export class PCx86Abi3Adapter implements WorkbenchAdapter {
  private readonly transport: Abi3Transport;
  private readonly displays;
  private readonly keyboard;
  private readonly hasMouse;
  private readonly hasSound;
  private readonly hasOptical;
  private optical: { id: string; close(): void } | null = null;
  private bays: (Floppy | null)[] = [];
  private display: string | null = null;
  private current: WorkbenchStatus | undefined;

  constructor(
    container: HTMLElement,
    private readonly launch: Launch,
    onFault: (error: Error) => void,
  ) {
    const { runtime, definition } = launch;
    const components: readonly Pcx86GeneratedComponent[] = definition.components;
    this.displays = components.filter((part) => part.type === 'video');
    this.keyboard = components.find((part) => part.type === 'keyboard')?.model;
    this.hasMouse = components.some((part) => part.type === 'mouse');
    this.hasSound = components.some((part) => part.type === 'soundblaster');
    this.hasOptical = components.some((part) => part.type === 'atapi');
    this.transport = new Abi3Transport(
      container,
      { ...runtime, profileSha256: runtime.profile.sha256 },
      onFault,
      {
        audio: this.hasSound,
        onClose: () => this.optical?.close(),
        rawNvram: browserActiveNvramTarget(launch)?.codec === PCX86_RAW_NVRAM_CODEC,
      },
    );
  }

  setAudio(settings: { muted: boolean; volume: number }) {
    if (!this.hasSound) throw new WorkbenchRefusal('No Sound Blaster output is bound');
    return this.transport.request(
      'audio',
      settings,
      (raw) =>
        z.strictObject({ state: z.enum(['running', 'blocked', 'unavailable']) }).parse(raw).state,
    );
  }

  private medium(slot: Slots[number], floppy: Floppy | null) {
    if (!floppy) return null;
    if (
      !floppy.chs ||
      !slot.supportedGeometries.some((geometry) => same(geometry, floppy.chs)) ||
      floppy.bytes.byteLength !== geometryBytes(floppy.chs) ||
      floppy.capacity * 1024 !== floppy.bytes.byteLength
    )
      throw new WorkbenchRefusal('The floppy image does not match the exact drive geometry');
    return {
      id: floppy.id,
      controller: this.launch.media.floppy.controller,
      slot: slot.id,
      capacityKiB: floppy.capacity,
      chs: floppy.chs,
      readOnly: floppy.readOnly,
      bytes: floppy.bytes.slice(0),
    };
  }

  private verifyStatus(
    raw: unknown,
    bays = this.bays,
    expected?: State,
    optical = this.optical?.id ?? null,
  ): WorkbenchStatus {
    const state = activeStatus.parse(raw);
    if ((expected && state.state !== expected) || (state.running && state.state !== 'running'))
      throw unexpected('machine state');
    if (
      state.activeDisplay !== this.display ||
      state.displays.length !== this.displays.length ||
      state.displays.some((display, index) => {
        const authorized = this.displays[index];
        return (
          display.id !== authorized?.id ||
          display.presentationWidth !== authorized.screenWidth ||
          display.presentationHeight !== authorized.screenHeight
        );
      })
    )
      throw unexpected('display topology');
    if ((state.mouseActive && !this.hasMouse) || (this.keyboard === 'us83' && state.leds !== null))
      throw unexpected('input devices');
    if (this.hasSound !== (state.audio !== undefined)) throw unexpected('audio status');
    if (
      this.hasOptical !== (state.optical !== undefined) ||
      (state.optical && (state.optical.id !== optical || (state.optical.reading && !optical)))
    )
      throw unexpected('optical drive status');
    const slots = this.launch.media.floppy.slots;
    if (
      state.floppies.length !== slots.length ||
      state.floppies.some(({ slot, selected, changed, uncertain }, index) => {
        const medium = bays[index];
        return (
          slot !== slots[index]?.id ||
          ((!medium || medium.readOnly) && (changed || uncertain)) ||
          !same(
            selected,
            medium ? { id: medium.id, chs: medium.chs, readOnly: medium.readOnly } : null,
          )
        );
      })
    )
      throw unexpected('floppy topology');
    const active = state.displays.find(({ id }) => id === state.activeDisplay);
    return {
      state: state.state,
      running: state.running,
      aborted: state.aborted,
      busy: state.busy,
      width: active?.width ?? 0,
      height: active?.height ?? 0,
      mode: active?.mode ?? null,
      leds: state.leds,
      activeDisplay: state.activeDisplay,
      mouseActive: state.mouseActive,
      ...(state.optical && { optical: state.optical }),
      ...(state.audio && { audio: state.audio }),
      drives: state.floppies.map(
        ({ selected, changed, uncertain }) => selected && { id: selected.id, changed, uncertain },
      ),
      floppyStatus: state.floppies.map(({ motor, changed, uncertain }) => ({
        motor,
        changed,
        uncertain,
      })),
    };
  }

  async mountOptical(medium: OpticalMedium | null) {
    if (!this.hasOptical) throw new WorkbenchRefusal('No optical drive is bound');
    if (medium && !validBrowserOpticalRead(medium.size, 0, 2048))
      throw new WorkbenchRefusal('Invalid optical image size');
    const source = medium && serveOptical(medium);
    try {
      return await this.transport.request(
        'mountOptical',
        medium && { id: medium.id, size: medium.size },
        (raw) => {
          const status = this.verifyStatus(raw, this.bays, undefined, medium?.id ?? null);
          this.optical?.close();
          this.optical = source && medium ? { id: medium.id, close: source.close } : null;
          return (this.current = status);
        },
        source?.port,
      );
    } catch (error) {
      source?.close();
      if (error instanceof Abi3RuntimeRefusal && !error.refusal.terminal)
        throw new WorkbenchRefusal(error.message, { cause: error });
      throw error;
    }
  }

  private async command(
    command:
      'status' | 'start' | 'pause' | 'resume' | 'stop' | 'reset' | 'scan' | 'releaseAll' | 'mouse',
    payload: unknown = null,
    expected?: State,
  ) {
    try {
      return await this.transport.request(
        command,
        payload,
        (raw) => (this.current = this.verifyStatus(raw, this.bays, expected)),
      );
    } catch (error) {
      if (error instanceof Abi3RuntimeRefusal && !error.refusal.terminal)
        throw new WorkbenchRefusal(error.message, { cause: error });
      throw error;
    }
  }

  async initialize(input: ConstructionMachineInput) {
    const { definition, firmware, media } = this.launch;
    const target = browserActiveNvramTarget(this.launch);
    const rawMode = target?.codec === PCX86_RAW_NVRAM_CODEC;
    if (input.nvram) {
      const seedTarget =
        rawMode && input.nvram.codec === PCX86_NVRAM_CODEC
          ? browserNvramTarget(this.launch)
          : target;
      if (!seedTarget) throw unexpected('NVRAM capability');
      await verifyWorkbenchNvram(seedTarget, input.nvram);
    }
    if (
      input.construction !== this.launch ||
      !(
        await (definition.version === 2
          ? verifyGeneratedConstruction(definition)
          : verifyPcx86Construction(definition))
      ).ok
    )
      throw unexpected('immutable construction identity');
    if (media.floppy.slots.some(({ selected }) => selected !== null))
      throw unexpected('initial floppy selection; select media in the Workbench');
    this.bays = [...input.bays];
    const floppies = media.floppy.slots.map((slot, index) =>
      this.medium(slot, this.bays[index] ?? null),
    );
    const selectedBytes = floppies.reduce(
      (total, floppy) => total + (floppy?.bytes.byteLength ?? 0),
      0,
    );
    if (!this.withinBudget(selectedBytes))
      throw new WorkbenchRefusal('The selected media exceed the runtime budget');
    const hardDisks =
      media.hardDisk?.slots.map(({ index, selected }) => {
        if (!selected) return null;
        if (!input.disk || input.disk.byteLength !== geometryBytes(selected.chs) || !media.hardDisk)
          throw unexpected('authorized hard disk geometry');
        return {
          id: selected.id,
          controller: media.hardDisk.controller,
          slot: index,
          table: media.hardDisk.table,
          driveType: selected.driveType,
          chs: selected.chs,
          bytes: input.disk.slice(0),
        };
      }) ?? [];
    await this.transport.request(
      'initialize',
      {
        definition,
        firmware: firmware.map(({ originalBytes, ...use }) => {
          const bytes = input.firmware.get(use.use);
          if (originalBytes <= 0 || bytes?.byteLength !== use.decoded.bytes)
            throw unexpected('authorized firmware');
          return { ...use, buffer: bytes.slice(0) };
        }),
        media: { floppies, hardDisks },
        ...(rawMode ? { nvramMode: PCX86_RAW_NVRAM_CODEC } : {}),
        ...(input.nvram ? { nvram: input.nvram } : {}),
      },
      (raw) => {
        const { nvramCodec } = z
          .object({ nvramCodec: z.enum([PCX86_NVRAM_CODEC, PCX86_RAW_NVRAM_CODEC]).optional() })
          .parse(raw);
        if (nvramCodec !== target?.codec) throw unexpected('NVRAM capability');
        validatePcx86Abi3Initialization(raw, {
          definition,
          media: {
            ...media,
            floppy: {
              ...media.floppy,
              slots: media.floppy.slots.map((slot, index) => {
                const floppy = floppies[index];
                return {
                  ...slot,
                  selected: floppy
                    ? {
                        id: floppy.id,
                        chs: floppy.chs,
                        readOnly: floppy.readOnly,
                      }
                    : null,
                };
              }),
            },
          },
        });
      },
    );
    const first = this.displays[0];
    if (!first) throw unexpected('display topology');
    return this.selectDisplay(first.id);
  }

  private withinBudget(floppyBytes: number) {
    const { budgets, media, firmware } = this.launch;
    const disk = media.hardDisk?.slots[0]?.selected;
    const mediaBytes = floppyBytes + (disk ? geometryBytes(disk.chs) : 0);
    return (
      floppyBytes <= budgets.floppyBytes &&
      mediaBytes <= budgets.selectedMediaBytes &&
      mediaBytes + firmware.reduce((total, use) => total + use.decoded.bytes, 0) <=
        budgets.transferBytes
    );
  }

  start() {
    return this.command('start', null, 'running');
  }
  pause() {
    return this.command('pause', null, 'paused');
  }
  resume() {
    return this.command('resume', null, 'running');
  }
  reset() {
    return this.command('reset');
  }
  status() {
    return this.command('status');
  }
  async releaseAll() {
    await this.command('releaseAll');
  }

  async keyInput(code: string, down: boolean) {
    const keys = constructionScanBytes(code, down, this.keyboard);
    if (keys.length) await this.command('scan', keys);
  }

  async mouse(dx: number, dy: number, buttons: number) {
    if (!this.current?.mouseActive) return;
    const clamp = (value: number) => Math.max(-127, Math.min(127, Math.trunc(value)));
    await this.command('mouse', { dx: clamp(dx), dy: clamp(dy), buttons: buttons & 3 });
  }

  async selectDisplay(id: string) {
    const authorized = this.displays.find((part) => part.id === id);
    if (!authorized) throw new WorkbenchRefusal('This display is unavailable');
    try {
      await this.transport.request(
        'display',
        { display: this.displays.length === 1 ? null : id },
        (raw) => {
          const display = displaySchema.parse(raw);
          if (
            display.id !== id ||
            display.presentationWidth !== authorized.screenWidth ||
            display.presentationHeight !== authorized.screenHeight
          )
            throw unexpected('selected display');
          this.display = id;
        },
      );
      return this.status();
    } catch (error) {
      if (error instanceof Abi3RuntimeRefusal && !error.refusal.terminal)
        throw new WorkbenchRefusal(error.message, { cause: error });
      throw error;
    }
  }

  async screenshot() {
    const display = this.displays.find(({ id }) => id === this.display);
    if (!display) throw new WorkbenchRefusal('No display is selected');
    try {
      return await this.transport
        .request(
          'screenshot',
          { display: this.displays.length === 1 ? null : display.id },
          async (raw) => {
            const result = z.object({ display: z.string(), png: z.instanceof(Blob) }).parse(raw);
            const header = await result.png.slice(0, 24).arrayBuffer();
            const bytes = new DataView(header);
            if (
              result.display !== display.id ||
              header.byteLength !== 24 ||
              bytes.getUint32(0) !== 0x89504e47 ||
              bytes.getUint32(4) !== 0x0d0a1a0a ||
              bytes.getUint32(8) !== 13 ||
              bytes.getUint32(12) !== 0x49484452 ||
              bytes.getUint32(16) !== display.screenWidth ||
              bytes.getUint32(20) !== display.screenHeight
            )
              throw unexpected('screenshot identity or PNG');
            return result.png;
          },
        )
        .then((png) => {
          if (
            png.size > Math.min(this.launch.budgets.screenshotBytes, BROWSER_SCREENSHOT_MAX_BYTES)
          )
            throw new WorkbenchRefusal('The screenshot is over the gallery size limit');
          return png;
        });
    } catch (error) {
      if (error instanceof Abi3RuntimeRefusal && !error.refusal.terminal)
        throw new WorkbenchRefusal(error.message, { cause: error });
      throw error;
    }
  }

  async exchange(index: DriveIndex, floppy: Floppy | null) {
    const { slots, controller } = this.launch.media.floppy;
    const slot = slots[index];
    if (!slot) throw new WorkbenchRefusal('This floppy drive is unavailable');
    if (
      floppy &&
      this.bays.some((other, position) => position !== index && other?.id === floppy.id)
    )
      throw new WorkbenchRefusal('This image is already mounted in another drive');
    const next = [...this.bays];
    next[index] = floppy;
    if (!this.withinBudget(next.reduce((sum, row) => sum + (row?.bytes.byteLength ?? 0), 0)))
      throw new WorkbenchRefusal('The selected media exceed the runtime budget');
    try {
      return await this.transport.request(
        'exchange',
        { controller, slot: slot.id, medium: this.medium(slot, floppy) },
        (raw) => {
          const reply = z
            .object({ status: z.unknown(), exports: z.array(captureExport).max(1) })
            .parse(raw);
          const status = this.verifyStatus(reply.status, next);
          const outgoing = this.bays[index];
          const row = reply.exports[0];
          if (
            status.floppyStatus?.[index]?.uncertain ||
            status.floppyStatus?.[index]?.changed ||
            (row &&
              (row.controller !== controller ||
                row.slot !== slot.id ||
                !same(row.chs, outgoing?.chs)))
          )
            throw unexpected('floppy exchange');
          verifyFloppyExports(
            reply.exports,
            [outgoing],
            [this.current?.drives[index] ?? null],
            true,
          );
          this.bays = next;
          this.current = status;
          return { ...status, ...(row ? { floppyExport: { id: row.id, bytes: row.bytes } } : {}) };
        },
      );
    } catch (error) {
      if (error instanceof Abi3RuntimeRefusal && !error.refusal.terminal)
        throw new WorkbenchRefusal(error.message, { cause: error });
      throw error;
    }
  }

  async captureStable() {
    const paused = await this.command('stop', null, 'paused');
    try {
      return await this.transport.request('capture', null, async (raw) => {
        const { exports, nvram, nvramError } = z
          .object({
            state: z.literal('disposed'),
            exports: z.array(captureExport).max(5),
            nvram: z.unknown().optional(),
            nvramError: z.unknown().optional(),
          })
          .parse(raw);
        const target = browserActiveNvramTarget(this.launch);
        const disk = this.launch.media.hardDisk;
        const selected = disk?.slots[0]?.selected;
        const row = selected ? exports.at(-1) : undefined;
        const floppies = selected ? exports.slice(0, -1) : exports;
        let last = -1;
        for (const floppy of floppies) {
          const index = this.launch.media.floppy.slots.findIndex(({ id }) => id === floppy.slot);
          if (
            index <= last ||
            floppy.controller !== this.launch.media.floppy.controller ||
            !same(floppy.chs, this.bays[index]?.chs)
          )
            throw unexpected('captured floppy identity or geometry');
          last = index;
        }
        verifyFloppyExports(floppies, this.bays, paused.drives);
        if (
          (selected &&
            (!row ||
              row.slot !== 0 ||
              row.controller !== disk?.controller ||
              row.id !== selected.id ||
              !same(row.chs, selected.chs) ||
              row.bytes.byteLength !== geometryBytes(selected.chs))) ||
          new Set(exports.map(({ bytes }) => bytes)).size !== exports.length ||
          exports.reduce((size, medium) => size + medium.bytes.byteLength, 0) >
            this.launch.budgets.captureBytes
        )
          throw unexpected('complete captured media');
        const media = {
          busy: false as const,
          floppies,
          ...(row ? { image: row.bytes } : {}),
        };
        if (target?.codec === PCX86_RAW_NVRAM_CODEC) {
          if (nvram === undefined) {
            const reason = {
              'nvram-checksum': 'The guest BIOS checksum is invalid.',
              'nvram-topology': 'The guest NVRAM no longer matches the powered hardware.',
              'nvram-invalid': 'The guest NVRAM bytes are invalid.',
            };
            const code = z
              .enum(['nvram-checksum', 'nvram-topology', 'nvram-invalid'])
              .safeParse(nvramError);
            return {
              ...media,
              nvramError: code.success
                ? reason[code.data]
                : 'The runtime did not report a valid NVRAM capture.',
            };
          }
          try {
            if (nvramError !== undefined) throw unexpected('NVRAM capture and error');
            const record = browserRawNvramSchema.parse(nvram);
            await verifyWorkbenchNvram(target, record);
            return { ...media, nvram: record };
          } catch {
            return { ...media, nvramError: 'The captured NVRAM could not be verified.' };
          }
        }
        if (target) {
          try {
            if (nvramError !== undefined) throw unexpected('NVRAM capability');
            const record = browserNvramSchema.nullable().parse(nvram);
            await verifyWorkbenchNvram(target, record);
            return { ...media, nvram: record };
          } catch {
            return { ...media, nvramError: 'The captured NVRAM could not be verified.' };
          }
        }
        if (nvram !== undefined || nvramError !== undefined) throw unexpected('NVRAM capability');
        return media;
      });
    } catch (error) {
      if (
        error instanceof Abi3RuntimeRefusal &&
        !error.refusal.terminal &&
        ['media-busy', 'capture-unstable', 'nvram-invalid', 'nvram-checksum'].includes(
          error.refusal.code,
        )
      )
        return {
          busy: true as const,
          paused,
          message: `${error.message} No new changes were retained.`,
        };
      throw error;
    }
  }

  dispose() {
    this.transport.cancel();
  }

  disposeGracefully() {
    return this.transport.disposeIfIdle();
  }
}

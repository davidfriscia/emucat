import type { AnyConstructionBrowserLaunch } from './browser-workbench.js';
import {
  canonicalPcx86Json,
  pcx86FontRoutes,
  type Pcx86GeneratedComponent,
} from './pcx86-construction.js';
import {
  isPcx86Abi3Record,
  pcx86Abi3CommandStates,
  type Pcx86Abi3Command,
} from './pcx86-abi3-wire.js';

const operations = [
  'start',
  'pause',
  'resume',
  'stop',
  'reset',
  'status',
  'scan',
  'releaseAll',
  'display',
  'screenshot',
  'exchange',
  'capture',
  'dispose',
] as const satisfies readonly Pcx86Abi3Command[];
type Media = AnyConstructionBrowserLaunch['media'];
type Slot = Media['floppy']['slots'][number];
type Authorization = {
  definition: AnyConstructionBrowserLaunch['definition'];
  media: {
    hardDisk: Media['hardDisk'];
    floppy: {
      controller: string;
      slots: (Omit<Slot, 'selected'> & {
        selected:
          | (Omit<NonNullable<Slot['selected']>, 'sha256' | 'readOnly'> & {
              readOnly: boolean;
            })
          | null;
      })[];
    };
  };
};

function same(value: unknown, expected: unknown) {
  return value !== undefined && canonicalPcx86Json(value) === canonicalPcx86Json(expected);
}

/** Call after the exact ABI 3 wire reply has been validated. */
export function validatePcx86Abi3Initialization(
  result: unknown,
  authorization: Authorization,
): void {
  const { definition, media } = authorization;
  const fail = (area: string): never => {
    throw new Error(`The ABI 3 runtime reported unexpected ${area}`);
  };
  const record = (value: unknown, area: string) => (isPcx86Abi3Record(value) ? value : fail(area));
  const check = (actual: unknown, expected: unknown, area: string) => {
    if (!same(actual, expected)) fail(area);
  };

  const reply = record(result, 'initialization');
  check(reply.state, 'ready', 'initialization state');
  check(reply.definitionDigest, definition.digest, 'definition digest');
  const native = record(reply.effective, 'effective hardware');
  const components: readonly Pcx86GeneratedComponent[] = definition.components;
  const cpu = components.find((part) => part.type === 'cpu');
  const bus = components.find((part) => part.type === 'bus');
  const board = components.find((part) => part.type === 'chipset');
  const keyboard = components.find((part) => part.type === 'keyboard');
  if (!cpu || !bus || !board || !keyboard) return fail('required components');
  check(
    native.components,
    components.map(({ id, type }) => ({ id, type })),
    'component identities',
  );
  check(native.cpu, { model: cpu.model, hz: cpu.hz, running: false }, 'CPU');
  check(native.busWidth, bus.addressBits, 'bus width');
  const { id, model, monitor, sw1, sw2, speaker } = record(native.chipset, 'chipset');
  check(
    { id, model, monitor, sw1, sw2, speaker },
    {
      id: board.id,
      model: board.model,
      monitor: board.monitor,
      sw1: board.sw1 ?? null,
      sw2: board.sw2 ?? null,
      speaker: board.speaker,
    },
    'chipset configuration',
  );
  check(native.keyboard, { id: keyboard.id, model: keyboard.model }, 'keyboard identity');
  const sound = components.find((part) => part.type === 'soundblaster');
  if (sound)
    check(
      native.soundblaster,
      { id: sound.id, model: sound.model, port: sound.port, irq: sound.irq, dma: sound.dma },
      'Sound Blaster resources',
    );
  else if (native.soundblaster !== undefined) fail('Sound Blaster resources');
  const optical = components.find((part) => part.type === 'atapi');
  if (optical)
    check(
      native.optical,
      { id: optical.id, interface: optical.interface, drive: optical.drive },
      'secondary ATAPI controller',
    );
  else if (native.optical !== undefined) fail('secondary ATAPI controller');

  if (!Array.isArray(native.memory)) return fail('memory regions');
  check(
    native.memory.map((row: unknown) => {
      const { id, address, bytes, role, allocation } = record(row, 'memory region');
      return { id, address, bytes, role, allocation };
    }),
    components
      .filter((part) => part.type === 'ram')
      .map((part) => ({
        id: part.id,
        address: part.address,
        bytes: part.length,
        role: part.role,
        allocation: part.allocation,
      })),
    'memory mappings',
  );
  check(
    native.roms,
    components
      .filter((part) => part.type === 'rom')
      .map((part) => ({
        id: part.id,
        role: part.role,
        address: part.address,
        bytes: part.length,
        aliases: part.aliases,
        firmware: part.firmware,
        notify: part.notify ?? null,
      })),
    'ROM mappings',
  );

  if (!Array.isArray(native.displays)) return fail('display topology');
  check(
    native.displays.map((row: unknown) => {
      const display = record(row, 'display');
      const { id, model, memoryBytes, presentationWidth, presentationHeight, fontOffsets } =
        display;
      return { id, model, memoryBytes, presentationWidth, presentationHeight, fontOffsets };
    }),
    components
      .filter((part) => part.type === 'video')
      .map((part) => {
        const { font } = part;
        const rom =
          font.kind === 'option-rom'
            ? components.find((component) => component.id === font.rom)
            : undefined;
        return {
          id: part.id,
          model: part.model,
          memoryBytes: part.memoryBytes,
          presentationWidth: part.screenWidth,
          presentationHeight: part.screenHeight,
          fontOffsets:
            font.kind === 'asset'
              ? pcx86FontRoutes[font.layout].offsets
              : ((rom?.type === 'rom' ? rom.notify?.offsets : undefined) ?? []),
        };
      }),
    'display topology',
  );
  if (!Array.isArray(native.peripherals)) return fail('peripheral topology');
  check(
    native.peripherals.map((row: unknown) => {
      const part = record(row, 'peripheral');
      return part.type === 'mouse'
        ? { id: part.id, type: part.type, serial: part.serial }
        : { id: part.id, type: part.type, adapter: part.adapter };
    }),
    components
      .filter(({ type }) => type === 'mouse' || type === 'serial' || type === 'parallel')
      .map((part) =>
        part.type === 'mouse'
          ? { id: part.id, type: part.type, serial: part.serial }
          : { id: part.id, type: part.type, adapter: 'adapter' in part ? part.adapter : undefined },
      ),
    'peripheral topology',
  );

  const { floppy, hardDisk } = media;
  check(
    native.floppy,
    {
      id: floppy.controller,
      slots: floppy.slots.map(({ id, capacityKiB, selected }) => ({
        id,
        capacityKiB,
        selected: selected && { id: selected.id, chs: selected.chs, readOnly: selected.readOnly },
      })),
    },
    'floppy topology',
  );
  check(
    native.hardDisk,
    hardDisk && {
      id: hardDisk.controller,
      model: hardDisk.model,
      interface: hardDisk.interface,
      table: hardDisk.table,
      slots: hardDisk.slots.map(({ index, constraint, selected }) => ({
        index,
        constraint,
        selected: selected && {
          id: selected.id,
          type: selected.driveType,
          chs: selected.chs,
          readOnly: false,
        },
      })),
    },
    'hard disk topology',
  );

  const supported: Pcx86Abi3Command[] = [...operations];
  if (components.some((part) => part.type === 'mouse')) supported.push('mouse');
  if (sound) supported.push('audio');
  if (optical) supported.push('mountOptical');
  check(
    reply.operations,
    supported.map((command) => ({
      command,
      states: pcx86Abi3CommandStates(command).filter((state) => state !== 'transport-ready'),
      conditional:
        command === 'mouse'
          ? 'peripheral.mouse'
          : command === 'audio'
            ? 'audio.soundblaster.sb2'
            : command === 'mountOptical'
              ? 'optical.atapi.secondary-pio'
              : null,
    })),
    'supported operations',
  );
}

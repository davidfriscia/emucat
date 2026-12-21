import { expect, it } from 'vitest';
import {
  browserNvramCapability,
  browserNvramTarget,
  browserActiveNvramTarget,
  browserRawNvramSchema,
  browserRawNvramTarget,
  generatedRawNvramSchema,
  generatedNvramVideoSchema,
  PCX86_NVRAM_CODEC,
  PCX86_RAW_NVRAM_CODEC,
  verifyWorkbenchNvram,
  type BrowserRawNvram,
  type BrowserRawNvramTarget,
} from '../src/browser-nvram.js';

const ibmBios = '872febf7d7034bfadf72ed1936e06600eca72456b9ded41d15b7a284de20337d';
const romHash = 'a'.repeat(64);
const digest = 'b'.repeat(64);
const vmId = 'c60d2586-05c2-4655-8862-65c87740ea60';

type Hardware = Parameters<typeof browserNvramTarget>[0];

function machine(model: 'ega' | 'vga'): Hardware {
  return {
    storageIdentity: { vmId },
    runtime: {
      nvramCodec: PCX86_NVRAM_CODEC,
      generatedNvram: true,
      generatedNvramVideo: [{ model, optionRomSha256: romHash }],
    },
    definition: {
      version: 2,
      digest,
      components: [
        { id: 'chipset', type: 'chipset', model: '5170', monitor: 'ega', speaker: true },
        {
          id: 'system',
          type: 'rom',
          role: 'bios',
          address: 0xf0000,
          length: 0x10000,
          aliases: [0xff0000],
          firmware: 'fw-bios',
        },
        {
          id: 'display',
          type: 'video',
          model,
          memoryBytes: 128 * 1024,
          screenWidth: 640,
          screenHeight: 480,
          font: { kind: 'option-rom', rom: 'option' },
        },
        {
          id: 'option',
          type: 'rom',
          role: 'video-option',
          address: 0xc0000,
          length: 0x4000,
          aliases: [],
          firmware: 'fw-option',
          notify: { video: 'display', offsets: [1, 2] },
        },
      ],
    },
    firmware: [
      { use: 'fw-bios', role: 'bios', consumer: 'system', decoded: { sha256: ibmBios } },
      { use: 'fw-option', role: 'video-option', consumer: 'option', decoded: { sha256: romHash } },
    ],
  };
}

it.each(['ega', 'vga'] as const)(
  'scopes an admitted IBM AT %s record to its own definition',
  (model) => {
    const input = machine(model);
    expect(browserNvramTarget(input)).toEqual({
      definitionVersion: 2,
      definitionDigest: digest,
      biosSha256: ibmBios,
      codec: PCX86_NVRAM_CODEC,
      vmId,
    });
    const newDigest = 'c'.repeat(64);
    expect(
      browserNvramTarget({ ...input, definition: { ...input.definition, digest: newDigest } }),
    ).toMatchObject({ definitionDigest: newDigest });
  },
);

it('does not apply the expanded route to unadvertised, mismapped, or legacy bindings', () => {
  const input = machine('ega');
  const [bios, option] = input.firmware;
  for (const hardware of [
    { ...input, runtime: { ...input.runtime, generatedNvramVideo: undefined } },
    { ...input, runtime: { ...input.runtime, generatedNvram: undefined } },
    { ...input, definition: { ...input.definition, version: 1 as const } },
    { ...input, firmware: [{ ...bios!, decoded: { sha256: romHash } }, option!] },
    { ...input, firmware: [bios!, { ...option!, decoded: { sha256: digest } }] },
    { ...input, firmware: [bios!, { ...option!, consumer: 'wrong-rom' }] },
    { ...input, firmware: [bios!, { ...option!, use: 'wrong-use' }] },
  ]) {
    expect(browserNvramTarget(hardware)).toBeNull();
    expect(browserNvramCapability(hardware)).not.toBe('supported');
  }
});

it('differentiates unresolved hardware, unqualified IBM and incompatible COMPAQ width', () => {
  expect(browserNvramCapability(null)).toBe('unresolved');
  const input = machine('vga');
  expect(
    browserNvramCapability({ ...input, runtime: { ...input.runtime, generatedNvramVideo: [] } }),
  ).toBe('unqualified');
  expect(
    browserNvramCapability({
      ...input,
      definition: {
        ...input.definition,
        components: input.definition.components.map((part) =>
          part.type === 'chipset' ? { ...part, model: 'deskpro386' } : part,
        ),
      },
      firmware: [
        {
          ...input.firmware[0]!,
          decoded: { sha256: '834ce0ae3865e1be69c81eaedf32e7d663b4927c29dcea38748659bf15da4d43' },
        },
        input.firmware[1]!,
      ],
    }),
  ).toBe('incompatible');
});

it('refuses ambiguous manifest advertisements for one video model', () => {
  expect(
    generatedNvramVideoSchema.safeParse([
      { model: 'ega', optionRomSha256: romHash },
      { model: 'ega', optionRomSha256: digest },
    ]).success,
  ).toBe(false);
});

it('requires a verified v2 identity and an exact effective primary disk or no HDC', () => {
  const hardware = machine('ega');
  const binding = { definitionDigest: digest, biosSha256: ibmBios, deviceModel: '5170' } as const;
  const launch = {
    ...hardware,
    media: { hardDisk: null },
    runtime: {
      ...hardware.runtime,
      generatedRawNvram: generatedRawNvramSchema.parse({
        codec: PCX86_RAW_NVRAM_CODEC,
        bindings: [binding],
      }),
    },
  };
  expect(browserRawNvramTarget(launch)).toEqual({
    diskAttached: false,
    target: { vmId, ...binding, definitionVersion: 2, codec: PCX86_RAW_NVRAM_CODEC },
  });
  expect(
    browserActiveNvramTarget({ ...launch, definition: { ...launch.definition, digest: romHash } })
      ?.codec,
  ).toBe(PCX86_NVRAM_CODEC);
  expect(
    browserRawNvramTarget({ ...launch, definition: { ...launch.definition, version: 1 } }),
  ).toBeNull();
  expect(
    browserRawNvramTarget({
      ...launch,
      firmware: launch.firmware.map((part) =>
        part.role === 'bios' ? { ...part, consumer: 'wrong-rom' } : part,
      ),
    }),
  ).toBeNull();
  const chs: [number, number, number, 512] = [615, 4, 17, 512];
  const hdc: Extract<Hardware['definition']['components'][number], { type: 'hdc' }> = {
    id: 'hdc',
    type: 'hdc',
    model: 'AT',
    table: 'AT',
    interface: 'at-pio',
    slots: [
      {
        index: 0,
        selection: 'vm-specific',
        empty: 'no-medium',
        constraint: { type: 2, chs },
      },
    ],
  };
  const withHdc = {
    ...launch,
    definition: {
      ...launch.definition,
      components: [...launch.definition.components, hdc],
    },
  };
  const selected = { driveType: 2, chs, readOnly: false };
  const hardDisk = { controller: 'hdc', model: 'AT', table: 'AT', interface: 'at-pio' };
  expect(browserRawNvramTarget(withHdc)).toBeNull();
  for (const slots of [
    [{ index: 0, selected: null }],
    [{ index: 1, selected }],
    [
      { index: 0, selected },
      { index: 1, selected },
    ],
    [{ index: 0, selected: { ...selected, chs: [614, 4, 17, 512] } }],
  ])
    expect(
      browserRawNvramTarget({ ...withHdc, media: { hardDisk: { ...hardDisk, slots } } }),
    ).toBeNull();
  expect(
    browserRawNvramTarget({
      ...withHdc,
      media: { hardDisk: { ...hardDisk, slots: [{ index: 0, selected }] } },
    })?.diskAttached,
  ).toBe(true);

  expect(
    generatedRawNvramSchema.safeParse({
      ...launch.runtime.generatedRawNvram,
      bindings: [binding, binding],
    }).success,
  ).toBe(false);
  expect(
    generatedRawNvramSchema.safeParse({ ...launch.runtime.generatedRawNvram, bindings: [] })
      .success,
  ).toBe(false);
});

it('verifies the cross-platform 47-byte record and rejects malformed, mismatched and bad-checksum records', async () => {
  const identity = {
    definitionVersion: 2,
    definitionDigest: digest,
    biosSha256: '834ce0ae3865e1be69c81eaedf32e7d663b4927c29dcea38748659bf15da4d43',
    deviceModel: 'deskpro386',
    codec: PCX86_RAW_NVRAM_CODEC,
  } as const;
  const target: BrowserRawNvramTarget = { ...identity, vmId };
  const record: BrowserRawNvram = {
    ...identity,
    byteLength: 47,
    payloadHex: '00'.repeat(46) + 'a5',
    sha256: 'ab9a94055014e135176a0750ed4299184faef2c1e75e945f179714729e5570ee',
  };
  await expect(verifyWorkbenchNvram(target, record)).resolves.toBeUndefined();
  for (const invalid of [
    { ...record, payloadHex: record.payloadHex.toUpperCase() },
    { ...record, payloadHex: `${record.payloadHex}\n` },
    { ...record, payloadHex: record.payloadHex.slice(2) },
    { ...record, byteLength: 48 },
    { ...record, offsets: [] },
    { ...record, definitionVersion: 1 },
  ])
    expect(browserRawNvramSchema.safeParse(invalid).success).toBe(false);
  await expect(
    verifyWorkbenchNvram(target, { ...record, payloadHex: `01${record.payloadHex.slice(2)}` }),
  ).rejects.toThrow('BIOS checksum');
  await expect(
    verifyWorkbenchNvram(target, { ...record, payloadHex: `00${record.payloadHex.slice(0, -2)}` }),
  ).rejects.toThrow('SHA-256');
  await expect(
    verifyWorkbenchNvram(target, { ...record, definitionDigest: romHash }),
  ).rejects.toThrow('device, definition and BIOS');
});

import { expect, it } from 'vitest';
import {
  browserNvramCapability,
  browserNvramTarget,
  generatedNvramVideoSchema,
  PCX86_NVRAM_CODEC,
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

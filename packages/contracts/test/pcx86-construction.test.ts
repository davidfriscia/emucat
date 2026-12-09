import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  canonicalPcx86Construction,
  canonicalPcx86Json,
  pcx86ConstructionJsonSchema,
  pcx86ConstructionSchema,
  validatePcx86Construction,
  verifyPcx86Construction,
} from '../src/index.js';
import type { Pcx86ConstructionDefinition } from '../src/index.js';

const fixture = (name: string) =>
  JSON.parse(
    readFileSync(new URL(`../fixtures/pcx86-construction/${name}.json`, import.meta.url), 'utf8'),
  ) as unknown;
const reference = () => pcx86ConstructionSchema.parse(fixture('ibm-at-5170'));
const part = <T extends Pcx86ConstructionDefinition['components'][number]['type']>(
  value: Pcx86ConstructionDefinition,
  type: T,
) =>
  value.components.find(
    (part): part is Pcx86ConstructionDefinition['components'][number] & { type: T } =>
      part.type === type,
  )!;

function codes(input: unknown) {
  const result = validatePcx86Construction(input);
  return result.ok ? [] : result.errors.map(({ code }) => code);
}

describe('PCx86 machine construction contract', () => {
  it.each(['ibm-pc-5150', 'ibm-xt-5160', 'ibm-at-5170', 'ibm-xt-ega', 'deskpro-386'])(
    'verifies the published %s vector',
    async (name) => {
      const value = pcx86ConstructionSchema.parse(fixture(name));
      expect(await verifyPcx86Construction(value)).toMatchObject({ ok: true });
      expect(canonicalPcx86Construction(value)).not.toContain('"digest"');
    },
  );

  it('publishes the exact structural schema and canonicalizes object keys without reordering arrays', () => {
    expect(fixture('schema')).toEqual(pcx86ConstructionJsonSchema());
    expect(canonicalPcx86Json({ z: [2, 1], a: { c: 16, b: 'x' }, o: undefined })).toBe(
      '{"a":{"b":"x","c":16},"z":[2,1]}',
    );
    for (const input of [NaN, -0, 1.2, '\u00e9'])
      expect(() => canonicalPcx86Json(input)).toThrow(TypeError);
  });

  it('rejects unknown versions, components and parameters and bounds pathological definitions', () => {
    const value = reference();
    expect(codes({ ...value, version: 2 })).toContain('schema_version');
    expect(codes({ ...value, components: [{ ...part(value, 'cpu'), type: 'script' }] })).toContain(
      'unknown_component_type',
    );
    expect(
      codes({ ...value, components: [{ ...part(value, 'cpu'), javascript: 'no' }] }),
    ).toContain('unknown_field');
    expect(codes({ ...value, components: Array(129).fill(value.components[0]) })).toEqual([
      'definition_bounds',
    ]);
    const cyclic: { next?: unknown } = {};
    cyclic.next = cyclic;
    expect(codes(cyclic)).toEqual(['definition_bounds']);
  });

  it('rejects duplicate IDs, bad dependency targets and missing required firmware', () => {
    const value = reference();
    part(value, 'mouse').serial = 'absent';
    part(value, 'cpu').id = part(value, 'bus').id;
    value.firmware = [];
    expect(codes(value)).toEqual(
      expect.arrayContaining(['duplicate_component', 'component_reference', 'firmware_binding']),
    );
  });

  it('checks bounds, alias uniqueness, reset coverage, and both explicit and device-aperture overlap', () => {
    const value = reference();
    const bios = part(value, 'rom');
    bios.aliases = [bios.address];
    expect(codes(value)).toEqual(expect.arrayContaining(['invalid_alias', 'reset_vector']));
    bios.aliases = [0xff8000];
    expect(codes(value)).toContain('invalid_alias');
    bios.aliases = [0xff0000];
    const ram = part(value, 'ram');
    value.components.push(
      {
        ...ram,
        id: 'overlap',
        role: 'sparse',
        address: 0xf8000,
        length: 0x2000,
        allocation: 'fixed',
      },
      {
        ...ram,
        id: 'avert',
        role: 'sparse',
        address: 0xb8000,
        length: 0x1000,
        allocation: 'fixed',
      },
    );
    expect(codes(value)).toEqual(expect.arrayContaining(['memory_overlap', 'video_aperture']));
    part(value, 'bus').addressBits = 20;
    expect(codes(value)).toEqual(expect.arrayContaining(['address_width', 'address_range']));
  });

  it('enforces controller and drive-table identity even for equal-capacity CHS', () => {
    const value = reference();
    const hdc = part(value, 'hdc');
    hdc.slots[0]!.constraint!.chs = [820, 3, 17, 512];
    expect(codes(value)).toContain('disk_geometry');
    hdc.table = 'COMPAQ';
    hdc.slots[1]!.index = 0;
    expect(codes(value)).toEqual(
      expect.arrayContaining(['disk_controller', 'disk_slots', 'required_capabilities']),
    );
  });

  it('refuses a digest for different otherwise-valid hardware', async () => {
    const value = reference();
    part(value, 'cpu').hz++;
    expect(await verifyPcx86Construction(value)).toMatchObject({
      ok: false,
      errors: [{ category: 'integrity', code: 'digest_mismatch' }],
    });
  });
});

import { readFileSync } from 'node:fs';
import { pcx86ConstructionSchema, pcx86FontRoutes } from '@emucat/contracts';
import type { Pcx86ConstructionDefinition } from '@emucat/contracts';
import { describe, expect, it } from 'vitest';
import { dryRunPcx86Crosswalk } from '../src/browser-construction/crosswalk.js';
import { curatedMachine } from '../src/browser-workbench/curated-hardware.js';
import { firmwareId } from '../src/browser-library/hardware/package.js';
import parity from '../../../packages/contracts/fixtures/pcx86-construction/b4-parity.json' with { type: 'json' };

const fixture = (name: string): unknown =>
  JSON.parse(
    readFileSync(
      new URL(
        `../../../packages/contracts/fixtures/pcx86-construction/${name}.json`,
        import.meta.url,
      ),
      'utf8',
    ),
  );
const part = <T extends Pcx86ConstructionDefinition['components'][number]['type']>(
  value: Pcx86ConstructionDefinition,
  type: T,
) =>
  value.components.find(
    (part): part is Pcx86ConstructionDefinition['components'][number] & { type: T } =>
      part.type === type,
  )!;

function evidence(record: (typeof parity.cases)[number]) {
  const definition = pcx86ConstructionSchema.parse(fixture(record.vector));
  const b4 = curatedMachine(record.membership.tupleId)!;
  const assets = definition.firmware.map((use) => {
    const asset = b4.firmware.find(({ path }) => path === use.sourcePath);
    if (!asset) throw new Error('Expected a B4 asset at the exact native source path');
    return {
      binding: use.id,
      assetId: asset.id,
      repository: definition.source.repository,
      revision: definition.source.revision,
      sourcePath: use.sourcePath,
      decoded: { bytes: asset.size, sha256: asset.sha256 },
    };
  });
  const disks = b4.disk
    ? [
        {
          slot: 0,
          templateId: b4.disk.id,
          table: b4.disk.controller,
          type: b4.disk.driveType,
          chs: b4.disk.chs,
        },
      ]
    : [];
  return { b4, candidate: { definition, assets, disks }, b4Keyboard: record.b4Keyboard };
}

describe('native/B4 static parity and documented deltas', () => {
  it.each(parity.cases)('compares $selector without claiming runtime parity', async (record) => {
    const {
      b4,
      candidate: { definition, assets },
    } = evidence(record);
    const {
      cpu,
      chipset,
      ram,
      roms,
      video,
      nativeKeyboard,
      floppy,
      disk,
      nativePeripherals,
      membership,
    } = record;
    expect(b4.machine).toBe(record.selector);
    expect([
      part(definition, 'cpu').model,
      part(definition, 'cpu').hz,
      part(definition, 'bus').addressBits,
    ]).toEqual(cpu);
    expect([b4.cpu, b4.cpuHz]).toEqual(cpu.slice(0, 2));
    expect(part(definition, 'chipset')).toMatchObject({
      ...chipset,
      speaker: parity.shared.nativeSpeaker,
    });
    expect(
      definition.components
        .filter((part) => part.type === 'ram')
        .map(({ address, length, allocation }) => [address, length, allocation]),
    ).toEqual(ram);
    expect([b4.conventionalBytes, b4.extendedBytes]).toEqual([ram[0]![1], ram[1]?.[1] ?? 0]);
    expect(
      definition.components
        .filter((part) => part.type === 'rom')
        .map(({ role, address, length, aliases }) => [role, address, length, aliases]),
    ).toEqual(roms);
    expect(
      assets.map(({ sourcePath, assetId }) => firmwareId(sourcePath) === assetId),
    ).not.toContain(false);
    const display = part(definition, 'video');
    expect([
      display.model,
      display.memoryBytes,
      display.screenWidth,
      display.screenHeight,
      display.font.kind === 'asset' && display.font.layout,
    ]).toEqual(video);
    expect(b4.video.toLowerCase()).toBe(display.model);
    expect(pcx86FontRoutes['ibm-cga-mda-8k'].offsets).toEqual(parity.shared.fontOffsets);
    expect(part(definition, 'keyboard').model).toBe(nativeKeyboard);
    expect(record.b4Keyboard === nativeKeyboard).toBe(record.vector !== 'ibm-at-5170');
    expect(part(definition, 'fdc').slots.map(({ capacityKiB }) => capacityKiB)).toEqual(floppy);
    expect(b4.floppyBays.map(({ capacityKiB }) => capacityKiB)).toEqual(floppy);
    expect(
      b4.floppyBays.every(
        ({ mediaKiB }) => JSON.stringify(mediaKiB) === JSON.stringify(record.b4FloppyMediaKiB),
      ),
    ).toBe(true);
    const controller = part(definition, 'hdc');
    if (disk) {
      expect(controller).toMatchObject({
        model: disk.model,
        interface: disk.interface,
        table: disk.table,
      });
      expect(controller.slots[0]?.constraint).toEqual({ type: disk.type, chs: disk.chs });
      expect(controller.slots[1]?.constraint).toBeNull();
      expect(b4.disk).toMatchObject({
        controller: disk.table,
        driveType: disk.type,
        chs: disk.chs,
        logicalBytes: disk.chs.reduce((bytes, dim) => bytes * dim, 1),
      });
    } else {
      expect(controller).toBeUndefined();
      expect(b4.disk).toBeNull();
    }
    const peripherals = definition.components.flatMap((component): [string, string | number][] =>
      component.type === 'mouse'
        ? [[component.type, component.serial]]
        : component.type === 'serial' || component.type === 'parallel'
          ? [[component.type, component.adapter]]
          : [],
    );
    expect(peripherals.sort()).toEqual(nativePeripherals);
    const { candidate } = evidence(record);
    expect(
      await dryRunPcx86Crosswalk({
        version: 1,
        candidate,
        inventory: [{ ...candidate, membership, attachedDigest: null }],
      }),
    ).toMatchObject({
      status: 'unique-match',
      matches: [membership],
      disposition: 'review-attachment',
    });
  });

  it('preserves DeskPro sparse memory, alias order, option-ROM routes, and COMPAQ table identity', () => {
    const deskpro = pcx86ConstructionSchema.parse(fixture('deskpro-386'));
    expect(deskpro.components).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'ram',
          role: 'compaq-high',
          address: 0xfa0000,
          length: 0x60000,
        }),
        expect.objectContaining({
          type: 'ram',
          role: 'extended',
          address: 0x100000,
          length: 0x100000,
        }),
        expect.objectContaining({
          type: 'rom',
          role: 'bios',
          aliases: [0xf0000, 0xffff0000, 0xffff8000],
        }),
        expect.objectContaining({
          type: 'rom',
          role: 'video-option',
          notify: { video: 'videoVGA', offsets: [0x378d, 0x3f8d, 0x4eba] },
        }),
        expect.objectContaining({ type: 'hdc', table: 'COMPAQ', interface: 'at-pio' }),
      ]),
    );
    expect(fixture('pcjr-missing-firmware')).toMatchObject({
      status: 'unresolved-source',
      issues: [{ code: 'missing_firmware' }],
    });
    expect(fixture('xt-unsupported-fpu')).toMatchObject({
      status: 'unsupported-component',
      issues: [{ code: 'unsupported_component', component: 'fpu8087' }],
    });
    expect(fixture('xt-ambiguous-override')).toMatchObject({
      status: 'ambiguous-semantics',
      issues: [{ code: 'ambiguous_reference' }],
    });
  });
});

describe('read-only B3 crosswalk', () => {
  const at = parity.cases[2]!;
  function example() {
    const { candidate } = evidence(at);
    const row = { ...structuredClone(candidate), membership: at.membership, attachedDigest: null };
    return { candidate, row };
  }

  it('reports zero, multiple and existing attachments without choosing or replacing them', async () => {
    const { candidate, row } = example();
    expect(await dryRunPcx86Crosswalk({ version: 1, candidate, inventory: [] })).toMatchObject({
      status: 'zero-matches',
      disposition: 'none',
    });
    const other = {
      ...row,
      membership: { ...row.membership, revision: row.membership.revision + 1 },
    };
    const dryRun = (...inventory: (typeof row)[]) =>
      dryRunPcx86Crosswalk({ version: 1, candidate, inventory });
    const first = await dryRun(row, other);
    expect(first).toMatchObject({ status: 'multiple-matches', disposition: 'none' });
    expect(await dryRun(other, row)).toEqual(first);
    expect(await dryRun(row, row)).toMatchObject({
      status: 'conflict',
      disposition: 'none',
      conflicts: [{ reasons: ['duplicate_membership'] }, { reasons: ['duplicate_membership'] }],
    });
    expect(
      await dryRunPcx86Crosswalk({
        version: 1,
        candidate,
        inventory: [{ ...row, attachedDigest: '0'.repeat(64) }],
      }),
    ).toMatchObject({
      status: 'conflict',
      disposition: 'none',
      conflicts: [{ reasons: ['immutable_attachment'] }],
    });
    expect(
      await dryRunPcx86Crosswalk({
        version: 1,
        candidate,
        inventory: [{ ...row, attachedDigest: candidate.definition.digest }],
      }),
    ).toMatchObject({ status: 'unique-match', disposition: 'already-attached' });
  });

  it('does not equate conflicting firmware identities or equal-capacity disk geometry', async () => {
    const { candidate, row } = example();
    row.assets[0]!.decoded.sha256 = 'f'.repeat(64);
    row.disks[0]!.chs = [820, 3, 17, 512];
    expect(await dryRunPcx86Crosswalk({ version: 1, candidate, inventory: [row] })).toMatchObject({
      status: 'conflict',
      matches: [],
      conflicts: [
        { membership: at.membership, reasons: ['firmware_identity', 'storage_association'] },
      ],
    });
  });
});

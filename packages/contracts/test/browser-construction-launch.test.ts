import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import wire from '../../../deploy/test/fixtures/pcx86-abi3/fixtures.json' with { type: 'json' };
import manifest from '../../../deploy/test/fixtures/pcx86-abi3/manifest.example.json' with { type: 'json' };
import pin from '../../../deploy/test/fixtures/pcx86-abi3/preview-pin.example.json' with { type: 'json' };
import definition from '../fixtures/pcx86-construction/ibm-pc-5150.json' with { type: 'json' };
import deskpro from '../fixtures/pcx86-construction/deskpro-386.json' with { type: 'json' };
import effective from '../../../deploy/test/fixtures/pcx86-abi3/effective.example.json' with { type: 'json' };
import {
  browserWorkbenchLaunchSchema,
  constructionBrowserLaunchSchema,
} from '../src/browser-workbench.js';
import { validatePcx86Abi3Initialization } from '../src/pcx86-abi3-initialization.js';
import { canonicalPcx86Construction, pcx86ConstructionSchema } from '../src/pcx86-construction.js';
import { verifyPcx86Construction } from '../src/pcx86-construction-validation.js';

function fixture() {
  const {
    ramBytes,
    firmwareBytes,
    floppyBytes,
    hardDiskBytes,
    selectedMediaBytes,
    transferBytes,
    captureBytes,
    screenshotBytes,
  } = manifest.constructionProfile.budgets;
  return {
    kind: 'pcx86-construction',
    vm: { emulatorType: 'pcjs', vmName: 'Fixture machine' },
    binding: {
      profileId: `profile-${'a'.repeat(20)}`,
      revision: 1,
      tupleId: `config-${'b'.repeat(20)}`,
      definitionDigest: definition.digest,
    },
    engineVersion: '2.30',
    title: 'Synthetic construction',
    qualification: 'experimental',
    runtime: {
      url: `${pin.runtimeOrigin}/${pin.archiveSha256}/runtime.html`,
      origin: pin.runtimeOrigin,
      protocol: pin.bridgeProtocol,
      adapter: pin.adapterCompatibility,
      release: pin.release,
      sourceRepository: pin.sourceRepository,
      sourceRevision: pin.sourceCommit,
      engineBaseline: pin.engineBaseline,
      archiveBytes: pin.archiveSize,
      archiveSha256: pin.archiveSha256,
      manifestSha256: pin.manifestSha256,
      profile: pin.profile,
    },
    definition,
    firmware: wire.initializeExample.firmware.map(
      (
        { use, consumer, role, sourceRevision, sourcePath, format, originalSha256, decoded },
        i,
      ) => ({
        use,
        consumer,
        role,
        sourceRevision,
        sourcePath,
        format,
        originalSha256,
        decoded,
        assetId: `firmware-${String(i).repeat(32)}`,
        originalBytes: decoded.bytes,
      }),
    ),
    media: {
      floppy: {
        controller: 'fdcNEC',
        slots: ['A', 'B'].map((id) => ({
          id,
          capacityKiB: 360,
          supportedGeometries: [[40, 2, 9, 512]],
          selected: null,
        })),
      },
      hardDisk: null,
    },
    budgets: {
      ramBytes,
      firmwareBytes,
      floppyBytes,
      hardDiskBytes,
      selectedMediaBytes,
      transferBytes,
      captureBytes,
      screenshotBytes,
    },
  };
}

it('accepts a distinct ABI 3 descriptor and rejects downgraded or unpinned runtime identity', () => {
  const input = fixture();
  expect(browserWorkbenchLaunchSchema.parse(input)).toEqual(input);
  for (const runtime of [
    { ...input.runtime, protocol: 2 },
    { ...input.runtime, origin: 'https://wrong.example' },
    { ...input.runtime, archiveSha256: 'f'.repeat(64) },
    { ...input.runtime, url: `${input.runtime.url}#session=wrong` },
  ])
    expect(browserWorkbenchLaunchSchema.safeParse({ ...input, runtime }).success).toBe(false);
});

it('rejects a replaced definition, a renamed firmware consumer, an unrepresented slot and an insufficient budget', () => {
  const input = fixture();
  const first = input.firmware[0]!;
  for (const descriptor of [
    { ...input, binding: { ...input.binding, definitionDigest: 'f'.repeat(64) } },
    { ...input, firmware: [{ ...first, consumer: 'romBIOS' }, ...input.firmware.slice(1)] },
    { ...input, media: { ...input.media, floppy: { ...input.media.floppy, slots: [] } } },
    { ...input, budgets: { ...input.budgets, firmwareBytes: 1024 } },
  ])
    expect(constructionBrowserLaunchSchema.safeParse(descriptor).success).toBe(false);
});

it('rejects an AT geometry substituted for a COMPAQ drive and selection in an unconstrained slot', async () => {
  const machine = pcx86ConstructionSchema.parse(deskpro);
  const hdc = machine.components.find((part) => part.type === 'hdc');
  const fdc = machine.components.find((part) => part.type === 'fdc');
  if (!hdc?.slots[0] || !fdc) throw new Error('Expected Deskpro disk controllers');
  hdc.slots[0].constraint = { type: 4, chs: [1023, 8, 17, 512] };
  machine.digest = createHash('sha256').update(canonicalPcx86Construction(machine)).digest('hex');
  expect((await verifyPcx86Construction(machine)).ok).toBe(true);
  const input = fixture();
  const sha256 = 'f'.repeat(64);
  const firmware = machine.firmware.map(({ id, consumer, role, format, sourcePath }, index) => {
    const rom = machine.components.find((part) => part.id === consumer);
    if (rom?.type !== 'rom') throw new Error('Expected Deskpro ROM');
    return {
      use: id,
      consumer,
      role,
      format,
      sourcePath,
      assetId: `firmware-${String(index).repeat(32)}`,
      sourceRevision: machine.source.revision,
      originalSha256: sha256,
      originalBytes: rom.length,
      decoded: { bytes: rom.length, sha256 },
    };
  });
  const launch = {
    ...input,
    definition: machine,
    binding: { ...input.binding, definitionDigest: machine.digest },
    firmware,
    media: {
      floppy: {
        controller: fdc.id,
        slots: fdc.slots.map(({ id, capacityKiB }) => ({
          id,
          capacityKiB,
          supportedGeometries: [[40, 2, 9, 512]],
          selected: null,
        })),
      },
      hardDisk: {
        controller: hdc.id,
        model: hdc.model,
        table: hdc.table,
        interface: hdc.interface,
        slots: hdc.slots.map(({ index, constraint }) => ({
          index,
          constraint,
          selectable: index === 0,
          selected:
            index === 0
              ? {
                  id: 'synthetic-disk',
                  driveType: 4,
                  chs: [1023, 8, 17, 512],
                  readOnly: false,
                  sha256,
                }
              : null,
        })),
      },
    },
  };
  expect(constructionBrowserLaunchSchema.safeParse(launch).success).toBe(true);
  launch.media.hardDisk.slots[0]!.selected!.chs = [940, 8, 17, 512];
  expect(constructionBrowserLaunchSchema.safeParse(launch).success).toBe(false);
  hdc.slots[0].constraint = null;
  launch.media.hardDisk.slots[0]!.constraint = null;
  launch.media.hardDisk.slots[0]!.selected!.chs = [1023, 8, 17, 512];
  expect(constructionBrowserLaunchSchema.safeParse(launch).success).toBe(false);
});

it('rejects native results with a substituted display, floppy identity or operation', () => {
  const launch = constructionBrowserLaunchSchema.parse(fixture());
  expect(() => validatePcx86Abi3Initialization(effective, launch)).not.toThrow();
  const substitute = structuredClone(effective);
  substitute.effective.displays[0]!.id = 'wrongDisplay';
  expect(() => validatePcx86Abi3Initialization(substitute, launch)).toThrow(/display topology/);
  const emptySlot = structuredClone(effective);
  emptySlot.effective.floppy.slots[0]!.id = 'C';
  expect(() => validatePcx86Abi3Initialization(emptySlot, launch)).toThrow(/floppy topology/);
  expect(() =>
    validatePcx86Abi3Initialization(
      {
        ...effective,
        operations: effective.operations.slice(1),
      },
      launch,
    ),
  ).toThrow(/supported operations/);
});

import { createHash } from 'node:crypto';
import {
  browserFloppyShapes,
  canonicalPcx86Construction,
  canonicalPcx86Json,
  pcx86ConstructionSchema,
  pcx86RequiredCapabilities,
} from '@emucat/contracts';
import { expect, it } from 'vitest';
import manifest from '../../../deploy/test/fixtures/pcx86-abi3/manifest.example.json' with { type: 'json' };
import pin from '../../../deploy/test/fixtures/pcx86-abi3/preview-pin.example.json' with { type: 'json' };
import fixture from '../../../packages/contracts/fixtures/pcx86-construction/ibm-pc-5150.json' with { type: 'json' };
import atFixture from '../../../packages/contracts/fixtures/pcx86-construction/ibm-at-5170.json' with { type: 'json' };
import {
  authenticatePcx86CapabilityProfile,
  constructionFloppyGeometries,
  evaluatePcx86Capability,
} from '../src/browser-construction/capability-profile.js';

it('projects the exact authenticated drive/media table without broadening the old profile', () => {
  const legacy = authenticatePcx86CapabilityProfile(
    manifest.constructionProfile,
    pin.profile.sha256,
  );
  expect(constructionFloppyGeometries(legacy, 1200)).toEqual([
    browserFloppyShapes[360],
    browserFloppyShapes[1200],
  ]);
  const { sha256: legacyDigest, ...body } = manifest.constructionProfile;
  const { parameters } = body;
  const candidate = {
    ...body,
    parameters: {
      ...parameters,
      floppy: {
        ...parameters.floppy,
        mediaKiB: [360, 720, 1200, 1440],
        shapes: browserFloppyShapes,
        driveMediaKiB: { 360: [360], 1200: [360, 720, 1200], 1440: [360, 720, 1200, 1440] },
      },
    },
  };
  const sha256 = createHash('sha256').update(canonicalPcx86Json(candidate)).digest('hex');
  expect(sha256).not.toBe(legacyDigest);
  const profile = authenticatePcx86CapabilityProfile({ ...candidate, sha256 }, sha256);
  expect(constructionFloppyGeometries(profile, 360)).toEqual([browserFloppyShapes[360]]);
  expect(constructionFloppyGeometries(profile, 1200)).toEqual([
    browserFloppyShapes[360],
    browserFloppyShapes[720],
    browserFloppyShapes[1200],
  ]);
  expect(constructionFloppyGeometries(profile, 1440)).toEqual([
    browserFloppyShapes[360],
    browserFloppyShapes[720],
    browserFloppyShapes[1200],
    browserFloppyShapes[1440],
  ]);
});

it('does not admit a structurally valid Sound Blaster on the previous ABI 3 profile', async () => {
  const profile = authenticatePcx86CapabilityProfile(
    manifest.constructionProfile,
    pin.profile.sha256,
  );
  const definition = pcx86ConstructionSchema.parse(fixture);
  definition.components = definition.components.filter((part) => part.type !== 'parallel');
  definition.components.push({
    id: 'isa-audio',
    sourcePath: definition.source.root,
    type: 'soundblaster',
    model: 'sb2',
    port: 0x220,
    irq: 7,
    dma: 1,
  });
  definition.capabilities = pcx86RequiredCapabilities(definition.components);
  definition.digest = createHash('sha256')
    .update(canonicalPcx86Construction(definition))
    .digest('hex');
  await expect(evaluatePcx86Capability(definition, profile)).resolves.toMatchObject({
    admitted: false,
    reason: {
      code: 'missing_capability',
      message: expect.stringContaining('audio.soundblaster.sb2'),
    },
  });
});
it('rejects a replaced pin and a changed profile body claiming the pinned fingerprint', () => {
  const raw = manifest.constructionProfile;
  expect(() => authenticatePcx86CapabilityProfile(raw, 'f'.repeat(64))).toThrow(
    /externally verified pin/,
  );
  expect(() =>
    authenticatePcx86CapabilityProfile(
      {
        ...raw,
        budgets: { ...raw.budgets, ramBytes: raw.budgets.ramBytes + 1 },
      },
      pin.profile.sha256,
    ),
  ).toThrow(/externally verified pin/);
});

it('does not admit an ATAPI drive on the previous ABI 3 profile', async () => {
  const profile = authenticatePcx86CapabilityProfile(
    manifest.constructionProfile,
    pin.profile.sha256,
  );
  const definition = pcx86ConstructionSchema.parse(atFixture);
  definition.components.push({
    id: 'optical',
    sourcePath: definition.source.root,
    type: 'atapi',
    interface: 'secondary-pio',
    drive: { index: 0, model: 'pcx86-cdrom', empty: 'no-medium' },
  });
  definition.capabilities = pcx86RequiredCapabilities(definition.components);
  definition.digest = createHash('sha256')
    .update(canonicalPcx86Construction(definition))
    .digest('hex');
  await expect(evaluatePcx86Capability(definition, profile)).resolves.toMatchObject({
    admitted: false,
    reason: {
      code: 'missing_capability',
      message: expect.stringContaining('optical.atapi.secondary-pio'),
    },
  });
});

it('admits a verified definition without conferring qualification; rejects changed digest and unsupported clock', async () => {
  const profile = authenticatePcx86CapabilityProfile(
    manifest.constructionProfile,
    pin.profile.sha256,
  );
  const definition = pcx86ConstructionSchema.parse(fixture);
  await expect(evaluatePcx86Capability(definition, profile)).resolves.toMatchObject({
    admitted: true,
    operations: profile.operations,
  });
  const cpu = definition.components.find((part) => part.type === 'cpu');
  if (!cpu) throw new Error('Expected a synthetic fixture CPU');
  cpu.hz = 5_000_000;
  await expect(evaluatePcx86Capability(definition, profile)).resolves.toMatchObject({
    admitted: false,
    reason: { code: 'definition_invalid' },
  });
  definition.digest = createHash('sha256')
    .update(canonicalPcx86Construction(definition))
    .digest('hex');
  await expect(evaluatePcx86Capability(definition, profile)).resolves.toMatchObject({
    admitted: false,
    reason: { code: 'unsupported_parameter_combination', component: cpu.id },
  });
});

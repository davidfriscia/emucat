import { createHash } from 'node:crypto';
import { canonicalPcx86Construction, pcx86ConstructionSchema } from '@emucat/contracts';
import { expect, it } from 'vitest';
import manifest from '../../../deploy/test/fixtures/pcx86-abi3/manifest.example.json' with { type: 'json' };
import pin from '../../../deploy/test/fixtures/pcx86-abi3/preview-pin.example.json' with { type: 'json' };
import fixture from '../../../packages/contracts/fixtures/pcx86-construction/ibm-pc-5150.json' with { type: 'json' };
import {
  authenticatePcx86CapabilityProfile,
  evaluatePcx86Capability,
} from '../src/browser-construction/capability-profile.js';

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

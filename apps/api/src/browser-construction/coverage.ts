import {
  authenticatePcx86CapabilityProfile,
  evaluatePcx86Capability,
} from './capability-profile.js';
import { constructionPackageReport, verifyConstructionPackage } from './import-package.js';

export async function constructionCoverage(
  raw: unknown,
  profileInput: unknown,
  profileDigest: string,
) {
  const data = await verifyConstructionPackage(raw);
  const profile = authenticatePcx86CapabilityProfile(profileInput, profileDigest);
  const { associations, ...inventory } = await constructionPackageReport(data);
  const definitions = new Map(
    data.definitions.map((definition) => [definition.digest, definition]),
  );
  const rows = [];
  for (const { digest, root, status } of associations) {
    const definition = digest ? definitions.get(digest) : undefined;
    if (!definition) {
      rows.push({ root, projection: status, canonicalVerified: false, admission: 'not-evaluated' });
      continue;
    }
    const result = await evaluatePcx86Capability(definition, profile);
    rows.push({
      root,
      digest,
      projection: 'fully-projected',
      canonicalVerified: true,
      importable: true,
      crosswalk: status,
      admission: result.admitted ? 'admitted' : result.reason.code,
      operations: result.admitted ? result.operations : [],
      firmwareUses: definition.firmware,
      topology: definition.components.filter(({ type }) =>
        ['video', 'fdc', 'hdc', 'keyboard', 'mouse'].includes(type),
      ),
      resources: result.admitted
        ? { ramBytes: result.ram, firmwareBytes: result.firmwareBytes }
        : undefined,
      applicationBrowserTest: 'not-run',
      qualification: 'not-assessed',
      operationalEligibility: 'not-established',
    });
  }
  return {
    ...inventory,
    profile: { id: profile.id, version: profile.version, sha256: profile.sha256 },
    budgets: profile.budgets,
    rows,
  };
}

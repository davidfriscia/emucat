import { parseArgs } from 'node:util';
import { writeFile } from 'node:fs/promises';
import {
  canonicalPcx86Json,
  pcx86ConstructionJsonSchema,
  pcx86SourcePath,
  pcx86Compare,
} from '@emucat/contracts';
import {
  MAX_PACKAGE_BYTES,
  SOURCE_COMMIT,
  verifyHardwarePackage,
} from '../browser-library/hardware/package.js';
import { authenticatePcx86CapabilityProfile } from './capability-profile.js';
import { constructionCoverage } from './coverage.js';
import { dryRunPcx86Crosswalk } from './crosswalk.js';
import {
  constructionPackageReport,
  MAX_CONSTRUCTION_PACKAGE,
  prepareConstructionPackage,
  reviewedConstructionPackage,
  verifyConstructionPackage,
} from './import-package.js';
import { auditInventoryFirmware } from './inventory-firmware-audit.js';
import { MAX_INVENTORY_SNAPSHOT, verifyInventorySnapshot } from './inventory-snapshot.js';
import { prepareQualificationPackage } from './qualification-package.js';
import {
  gitPcx86Source,
  readBounded,
  sha256,
  snapshotPcx86Source,
  SourceFailure,
} from './source.js';

function inventory(input: string) {
  const rows = input.trimEnd().split(/\r?\n/);
  if (!rows.shift()?.startsWith('source_path,definition_kind,family,') || rows.length > 512)
    throw new SourceFailure('invalid_inventory', 'Expected a bounded B4-R1 assessment CSV.');
  const seen = new Set<string>();
  const counts = { browserXml: 0, browserJsonCandidates: 0, toolFixtures: 0 };
  const roots: { root: string; family: string }[] = [];
  for (const row of rows) {
    // The assessed first three columns are unquoted ASCII tokens. Later columns are not inputs.
    const match =
      /^([A-Za-z0-9_/.-]+),(browser-xml|browser-json-candidate|tool-fixture),([A-Za-z0-9_/.-]+),/.exec(
        row,
      );
    if (!match)
      throw new SourceFailure('invalid_inventory', 'Unrecognized assessment inventory row.');
    const [, path, kind, family] = match;
    if (kind === 'browser-json-candidate') counts.browserJsonCandidates++;
    else if (kind === 'tool-fixture') counts.toolFixtures++;
    else {
      const root = pcx86SourcePath.parse(path);
      if (seen.has(root))
        throw new SourceFailure('invalid_inventory', 'Duplicate XML root in assessment CSV.');
      seen.add(root);
      counts.browserXml++;
      roots.push({ root, family: family! });
    }
  }
  return { counts, roots: roots.sort((a, b) => pcx86Compare(a.root, b.root)) };
}

function output(value: unknown) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}
async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      git: { type: 'string' },
      snapshot: { type: 'string' },
      revision: { type: 'string' },
      compiler: { type: 'string' },
      root: { type: 'string' },
      inventory: { type: 'string' },
      'reviewed-bootstrap': { type: 'string' },
    },
  });
  if (positionals[0] === 'schema' && positionals.length === 1 && !Object.keys(values).length) {
    output(pcx86ConstructionJsonSchema());
    return;
  }
  if (
    positionals[0] === 'prepare-qualification' &&
    positionals.length >= 4 &&
    Object.keys(values).every((key) => key === 'reviewed-bootstrap')
  ) {
    const [, proposalPath, destination, ...records] = positionals;
    const proposal = await verifyConstructionPackage(
      JSON.parse(readBounded(proposalPath!, MAX_CONSTRUCTION_PACKAGE).toString('utf8')),
    );
    const evidence = prepareQualificationPackage(proposal, records, values['reviewed-bootstrap']);
    const canonical = canonicalPcx86Json(evidence);
    await writeFile(destination!, canonical, { flag: 'wx', mode: 0o600 });
    output({ packageSha256: sha256(canonical), entries: evidence.entries.length });
    return;
  }
  if (positionals[0] === 'crosswalk' && positionals.length === 2 && !Object.keys(values).length) {
    const input: unknown = JSON.parse(
      readBounded(positionals[1]!, 8 * 1024 * 1024).toString('utf8'),
    );
    output(await dryRunPcx86Crosswalk(input));
    return;
  }
  if (
    positionals[0] === 'prepare-package' &&
    positionals.length === 4 &&
    Object.keys(values).every((key) => key === 'revision')
  ) {
    const [, git, evidence, destination] = positionals;
    const data = await prepareConstructionPackage(
      gitPcx86Source(git!, values.revision ?? SOURCE_COMMIT),
      JSON.parse(readBounded(evidence!, 1024 * 1024).toString('utf8')),
    );
    await writeFile(destination!, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
    output(await constructionPackageReport(data));
    return;
  }
  if (
    positionals[0] === 'verify-package' &&
    positionals.length === 2 &&
    !Object.keys(values).length
  ) {
    const data = await verifyConstructionPackage(
      JSON.parse(readBounded(positionals[1]!, MAX_CONSTRUCTION_PACKAGE).toString('utf8')),
    );
    output(await constructionPackageReport(data));
    return;
  }
  if (
    positionals[0] === 'review-package' &&
    positionals.length === 4 &&
    !Object.keys(values).length
  ) {
    const [, inventoryPackage, review, destination] = positionals;
    const data = await reviewedConstructionPackage(
      await verifyConstructionPackage(
        JSON.parse(readBounded(inventoryPackage!, MAX_CONSTRUCTION_PACKAGE).toString('utf8')),
      ),
      JSON.parse(readBounded(review!, MAX_CONSTRUCTION_PACKAGE).toString('utf8')),
    );
    const bytes = JSON.stringify(data);
    if (Buffer.byteLength(bytes) > MAX_CONSTRUCTION_PACKAGE)
      throw new SourceFailure('package_size', 'Construction package exceeds its input limit.');
    const report = await constructionPackageReport(data);
    await writeFile(destination!, bytes, { flag: 'wx', mode: 0o600 });
    output(report);
    return;
  }
  if (positionals[0] === 'coverage' && positionals.length === 4 && !Object.keys(values).length) {
    const [, inventoryPackage, profile, digest] = positionals;
    output(
      await constructionCoverage(
        JSON.parse(readBounded(inventoryPackage!, MAX_CONSTRUCTION_PACKAGE).toString('utf8')),
        JSON.parse(readBounded(profile!, 32 * 1024).toString('utf8')),
        digest!,
      ),
    );
    return;
  }
  if (
    positionals[0] === 'reconcile-inventory' &&
    positionals.length === 8 &&
    !Object.keys(values).length
  ) {
    const [, git, inventoryPackage, baseline, snapshot, profile, profileDigest, proposed] =
      positionals;
    const { reconcileHistoricalInventory } = await import('./inventory-reconciliation.js');
    const construction = await verifyConstructionPackage(
      JSON.parse(readBounded(inventoryPackage!, MAX_CONSTRUCTION_PACKAGE).toString('utf8')),
    );
    const { report, reviewed } = await reconcileHistoricalInventory(
      construction,
      verifyHardwarePackage(readBounded(baseline!, MAX_PACKAGE_BYTES)),
      verifyInventorySnapshot(
        JSON.parse(readBounded(snapshot!, MAX_INVENTORY_SNAPSHOT).toString('utf8')),
      ),
      gitPcx86Source(git!, construction.sourceRevision),
      authenticatePcx86CapabilityProfile(
        JSON.parse(readBounded(profile!, 32 * 1024).toString('utf8')),
        profileDigest!,
      ),
    );
    const proposal = await reviewedConstructionPackage(construction, reviewed);
    const bytes = JSON.stringify(proposal);
    if (Buffer.byteLength(bytes) > MAX_CONSTRUCTION_PACKAGE)
      throw new SourceFailure('package_size', 'Construction package exceeds its input limit.');
    await writeFile(proposed!, bytes, { flag: 'wx', mode: 0o600 });
    output({
      ...report,
      proposedPackageSha256: proposal.packageSha256,
      proposedAttachments: reviewed.length,
    });
    return;
  }
  if (
    positionals[0] === 'audit-inventory-firmware' &&
    positionals.length === 3 &&
    !Object.keys(values).length
  ) {
    const [, snapshot, mediaRoot] = positionals;
    output(
      await auditInventoryFirmware(
        verifyInventorySnapshot(
          JSON.parse(readBounded(snapshot!, MAX_INVENTORY_SNAPSHOT).toString('utf8')),
        ),
        mediaRoot!,
      ),
    );
    return;
  }
  const { git, snapshot, revision, compiler, root, inventory: csv } = values;
  if (
    positionals.length ||
    !revision ||
    !compiler ||
    Boolean(git) === Boolean(snapshot) ||
    Boolean(root) === Boolean(csv)
  )
    throw new SourceFailure(
      'usage',
      'Use schema, crosswalk FILE, prepare-package PCJS BASELINE OUTPUT [--revision SHA], review-package PACKAGE EVIDENCE OUTPUT, verify-package PACKAGE, prepare-qualification PROPOSAL OUTPUT RECORD... [--reviewed-bootstrap FILE], coverage PACKAGE PROFILE PROFILE_SHA256, reconcile-inventory PCJS CONSTRUCTION HISTORICAL SNAPSHOT PROFILE PROFILE_SHA256 PROPOSED, audit-inventory-firmware SNAPSHOT MEDIA_ROOT, or (--git DIR | --snapshot DIR) --revision SHA --compiler 1.0.0 (--root PATH | --inventory CSV).',
    );
  const source = git ? gitPcx86Source(git, revision) : snapshotPcx86Source(snapshot!, revision);
  const { compilePcx86Definition } = await import('./compiler.js');
  if (root) {
    const projection = compilePcx86Definition(source, root, compiler);
    output(projection);
    if (!projection.definition) process.exitCode = 2;
    return;
  }
  const { counts, roots } = inventory(readBounded(csv!, 1024 * 1024).toString('utf8'));
  output({
    revision,
    compiler,
    counts,
    results: roots.map(({ root, family }) => {
      const { definition, closure, ...report } = compilePcx86Definition(source, root, compiler);
      return { family, ...report, closureFiles: closure?.length, digest: definition?.digest };
    }),
  });
}

try {
  await main();
} catch (error) {
  const issue =
    error instanceof SourceFailure
      ? { code: error.code, message: error.message, sourcePath: error.sourcePath }
      : {
          code: 'input_or_io_error',
          message: 'Invalid CLI input, source revision, or unreadable local input.',
        };
  process.stderr.write(`${JSON.stringify(issue)}\n`);
  process.exitCode = 1;
}

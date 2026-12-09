import { parseArgs } from 'node:util';
import { writeFile } from 'node:fs/promises';
import { pcx86ConstructionJsonSchema, pcx86SourcePath, pcx86Compare } from '@emucat/contracts';
import { SOURCE_COMMIT } from '../browser-library/hardware/package.js';
import { compilePcx86Definition } from './compiler.js';
import { constructionCoverage } from './coverage.js';
import { dryRunPcx86Crosswalk } from './crosswalk.js';
import {
  constructionPackageReport,
  MAX_CONSTRUCTION_PACKAGE,
  prepareConstructionPackage,
  reviewedConstructionPackage,
  verifyConstructionPackage,
} from './import-package.js';
import { gitPcx86Source, readBounded, snapshotPcx86Source, SourceFailure } from './source.js';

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
    },
  });
  if (positionals[0] === 'schema' && positionals.length === 1 && !Object.keys(values).length) {
    output(pcx86ConstructionJsonSchema());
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
    !Object.keys(values).length
  ) {
    const [, git, evidence, destination] = positionals;
    const data = await prepareConstructionPackage(
      gitPcx86Source(git!, SOURCE_COMMIT),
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
      'Use schema, crosswalk FILE, prepare-package PCJS BASELINE OUTPUT, review-package PACKAGE EVIDENCE OUTPUT, verify-package PACKAGE, coverage PACKAGE PROFILE PROFILE_SHA256, or (--git DIR | --snapshot DIR) --revision SHA --compiler 1.0.0 (--root PATH | --inventory CSV).',
    );
  const source = git ? gitPcx86Source(git, revision) : snapshotPcx86Source(snapshot!, revision);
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

import { parseArgs } from 'node:util';
import { pcx86ConstructionJsonSchema, pcx86SourcePath, pcx86Compare } from '@emucat/contracts';
import { compilePcx86Definition } from './compiler.js';
import { dryRunPcx86Crosswalk } from './crosswalk.js';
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
      'Use schema, crosswalk FILE, or (--git DIR | --snapshot DIR) --revision SHA --compiler 1.0.0 (--root PATH | --inventory CSV).',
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

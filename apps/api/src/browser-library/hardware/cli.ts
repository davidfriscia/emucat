import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readBoundedFile, sha256 } from '../../browser-workbench/reference-package.js';
import { loadConfig } from '../../config.js';
import { loadMigrations, pendingMigrations } from '../../db/migrate.js';
import { createPool } from '../../db/pool.js';
import { loadDotEnv } from '../../env.js';
import {
  buildHardwarePackage,
  digestSchema,
  MAX_PACKAGE_BYTES,
  SOURCE_COMMIT,
  sourceCommitSchema,
  verifyHardwarePackage,
} from './package.js';
import { importHardwareLibrary } from './store.js';

async function stdinPackage(): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of process.stdin) {
    if (!Buffer.isBuffer(chunk)) throw new Error('Expected binary hardware package on stdin');
    length += chunk.length;
    if (length > MAX_PACKAGE_BYTES) throw new Error('Hardware package exceeds input limit');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length);
}

async function prepareSource(
  repository: string,
  generatorPath: string,
  output: string,
  commit: string,
  roots?: readonly string[],
) {
  sourceCommitSchema.parse(commit);
  const generator = await readBoundedFile(generatorPath, 128 * 1024);
  if (sha256(generator) !== 'b565105019782b004baa39a28f884314595b0505ba23d6f1a29e422acdf869d3')
    throw new Error('The B0.3 inventory tool does not match its reviewed SHA-256');
  const dir = await mkdtemp(join(tmpdir(), 'emucat-pcjs-inventory-'));
  try {
    const script = generator
      .toString('utf8')
      .replace('PIN = "34b65f9abfff12ee6916f689bdafe6f1c33c3b9c"', `PIN = "${commit}"`);
    execFileSync(
      process.platform === 'win32' ? 'py' : 'python3',
      ['-I', '-', '--repo', repository, '--emucat', process.cwd(), '--out', dir],
      {
        input: script,
        timeout: 180_000,
        maxBuffer: 1024 * 1024,
        windowsHide: true,
        env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1' },
      },
    );
    return await prepare(repository, dir, output, commit, roots);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function prepare(
  repository: string,
  directory: string,
  output: string,
  commit: string,
  roots?: readonly string[],
) {
  const bytes = await buildHardwarePackage(repository, directory, commit, roots);
  await writeFile(output, bytes, { flag: 'wx', mode: 0o600 });
  return verifyHardwarePackage(bytes).preview;
}

try {
  const [command, ...args] = process.argv.slice(2);
  const [first, second, third, commit = SOURCE_COMMIT] = args;
  if (
    command === 'prepare-selected-source' &&
    args.length >= 5 &&
    args.length <= 36 &&
    first &&
    second &&
    third
  ) {
    console.log(
      JSON.stringify(await prepareSource(first, second, third, commit, args.slice(4)), null, 2),
    );
  } else if (
    (command === 'prepare' || command === 'prepare-source') &&
    (args.length === 3 || args.length === 4) &&
    first &&
    second &&
    third
  ) {
    const build = command === 'prepare-source' ? prepareSource : prepare;
    console.log(JSON.stringify(await build(first, second, third, commit), null, 2));
  } else if (
    (command === 'verify' || command === 'preview') &&
    ((args.length === 1 && args[0]) ||
      (command === 'verify' && args.length === 2 && first === '--expect' && second))
  ) {
    const packagePath = args.length === 1 ? first : undefined;
    const bytes = packagePath
      ? await readBoundedFile(packagePath, MAX_PACKAGE_BYTES)
      : await stdinPackage();
    const verified = verifyHardwarePackage(bytes);
    const expected = args.length === 2 ? digestSchema.parse(second) : null;
    if (expected !== null && verified.preview.packageSha256 !== expected)
      throw new Error('Hardware package does not match the reviewed digest');
    console.log(JSON.stringify(verified.preview, null, 2));
  } else if (
    command === 'import' &&
    (args.length === 0 || (args.length === 2 && first === '--expect'))
  ) {
    const expected = second === undefined ? null : digestSchema.parse(second);
    const verified = verifyHardwarePackage(await stdinPackage());
    if (
      (expected !== null && expected !== verified.preview.packageSha256) ||
      (expected === null && verified.preview.source.commit !== SOURCE_COMMIT)
    )
      throw new Error('A reviewed matching package SHA-256 is required for this import');
    loadDotEnv();
    const config = loadConfig();
    const pool = createPool(config.database);
    try {
      if ((await pendingMigrations((sql) => pool.query(sql), await loadMigrations())).length > 0) {
        throw new Error('Database migrations are not current for the deployed API');
      }
      const status = await importHardwareLibrary(pool, config.browserMediaPath, verified);
      console.log(JSON.stringify({ status, ...verified.preview }, null, 2));
    } finally {
      await pool.end();
    }
  } else {
    throw new Error(
      'Usage: prepare PCJS_REPOSITORY INVENTORY_DIRECTORY OUTPUT [SOURCE_COMMIT] | prepare-source PCJS_REPOSITORY REVIEWED_B03_SCRIPT OUTPUT [SOURCE_COMMIT] | prepare-selected-source PCJS_REPOSITORY REVIEWED_B03_SCRIPT OUTPUT SOURCE_COMMIT ROOT... | preview PACKAGE | verify PACKAGE | import [--expect SHA256] < PACKAGE',
    );
  }
} catch (error) {
  console.error(
    error instanceof Error ? error.message : 'Hardware library package operation failed',
  );
  process.exitCode = 1;
}

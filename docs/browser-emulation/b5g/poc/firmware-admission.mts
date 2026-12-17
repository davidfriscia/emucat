import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { pcx86FontRoutes } from '../../../../packages/contracts/src/index.js';
import { evaluatePcx86Capability } from '../../../../apps/api/src/browser-construction/capability-profile.js';
import {
  compilePcx86Definition,
  PCX86_COMPILER_VERSION,
} from '../../../../apps/api/src/browser-construction/compiler.js';
import { gitPcx86Source } from '../../../../apps/api/src/browser-construction/source.js';
import { verifyConstructionRuntime } from '../../../../apps/api/src/browser-workbench/construction-runtime.js';
import { decodeRom } from '../../../../apps/api/src/browser-workbench/reference-package.js';

const [pcjs, archivePath, out] = process.argv.slice(2);
assert(
  pcjs && archivePath && out,
  'Pass absolute PCjs checkout, pinned archive, and a new CSV path.',
);
const pin = JSON.parse(
  await readFile(
    new URL('../../../../deploy/browser-construction-runtime-pin.json', import.meta.url),
    'utf8',
  ),
);
const runtime = await verifyConstructionRuntime(
  await readFile(archivePath),
  pin,
  `https://runtime.example.test/${pin.archiveSha256}/runtime.html`,
  'https://app.example.test',
  'production',
);
const git = (args: string[]) =>
  execFileSync('git', ['-C', pcjs, ...args], {
    maxBuffer: 8 * 1024 * 1024,
    timeout: 15_000,
    env: {
      ...process.env,
      GIT_NO_LAZY_FETCH: '1',
      GIT_NO_REPLACE_OBJECTS: '1',
      GIT_ALLOW_PROTOCOL: '',
    },
  });
const source = gitPcx86Source(pcjs, pin.sourceCommit);
const xml = new Map<string, Uint8Array | undefined>();
const assets = new Map<string, Buffer>();
const getAsset = (path: string) => {
  if (!assets.has(path)) assets.set(path, git(['show', `${source.revision}:${path}`]));
  return assets.get(path)!;
};
const roots = git(['ls-tree', '-rz', '--name-only', source.revision, '--', 'machines/pcx86'])
  .toString()
  .split('\0')
  .filter((path) => path.endsWith('/machine.xml'));
const output: string[][] = [
  ['source_revision', 'root', 'definition_digest', 'result', 'reason', 'firmware_paths'],
];
for (const root of roots) {
  const projection = compilePcx86Definition(
    {
      ...source,
      readXml(path) {
        if (!xml.has(path)) xml.set(path, source.readXml(path));
        return xml.get(path);
      },
    },
    root,
    PCX86_COMPILER_VERSION,
  );
  const { definition } = projection;
  const failure = (status: string, reason: string, paths = '') =>
    output.push([source.revision, root, definition?.digest ?? '', status, reason, paths]);
  if (!definition) {
    failure(
      'projection-blocked',
      `${projection.status}: ${projection.issues.map(({ code }) => code).join('; ')}`,
    );
    continue;
  }
  const paths = definition.firmware.map(({ sourcePath }) => sourcePath).join(' | ');
  const admission = await evaluatePcx86Capability(definition, runtime.profile);
  if (!admission.admitted) {
    failure('profile-blocked', `${admission.reason.code}: ${admission.reason.message}`, paths);
    continue;
  }
  try {
    for (const use of definition.firmware) {
      const owner = definition.components.find(({ id }) => id === use.consumer);
      assert(owner);
      const expected =
        owner.type === 'rom'
          ? owner.length
          : owner.type === 'video' && owner.font.kind === 'asset'
            ? pcx86FontRoutes[owner.font.layout].bytes
            : undefined;
      assert(expected);
      const original = getAsset(use.sourcePath);
      const raw =
        use.format === 'json' || use.format === 'json5' ? decodeRom(original, expected) : original;
      assert.equal(raw.length, expected, `Length mismatch: ${use.sourcePath}`);
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message.split(/\r?\n/)[0]! : String(error);
    failure('firmware-blocked', reason, paths);
    continue;
  }
  failure('statically-admitted', '', paths);
}
const escape = (value: string) => `"${value.replaceAll('"', '""')}"`;
await writeFile(out, output.map((row) => row.map(escape).join(',')).join('\n') + '\n', {
  flag: 'wx',
});
const rows = output.slice(1);
console.log(`Checked ${roots.length} XML roots against ${pin.profile.sha256}`);
console.log(
  Object.fromEntries(
    [...new Set(rows.map((row) => row[3]))].map((status) => [
      status,
      rows.filter((row) => row[3] === status).length,
    ]),
  ),
);
console.log(
  'Distinct statically admitted firmware paths:',
  new Set(
    rows.filter((row) => row[3] === 'statically-admitted').flatMap((row) => row[5]!.split(' | ')),
  ).size,
);

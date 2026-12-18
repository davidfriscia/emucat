import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const [, , pcjs, candidate] = process.argv;
assert(
  pcjs && process.argv.length <= 4,
  'Usage: node scripts/check-pcx86-abi3-contracts.mjs PCJS_CHECKOUT [CANDIDATE_SHA]',
);
const pin = JSON.parse(
  readFileSync(new URL('../deploy/browser-construction-runtime-pin.json', import.meta.url), 'utf8'),
);
const revision = candidate ?? pin.sourceCommit;
assert(typeof revision === 'string' && /^[a-f0-9]{40}$/.test(revision), 'Expected a full PCjs SHA');
const files = {
  'deploy/bin/pcx86-abi3': ['manifest.schema.json', 'profile.schema.json'],
  'packages/contracts/src': ['protocol.schema.json'],
  'deploy/test/fixtures/pcx86-abi3': [
    'fixtures.json',
    'effective.example.json',
    'manifest.example.json',
    'preview-pin.example.json',
  ],
};
for (const [local, names] of Object.entries(files)) {
  for (const file of names) {
    const expected = execFileSync(
      'git',
      ['--no-replace-objects', '-C', pcjs, 'show', `${revision}:tools/emucat-runtime/abi3/${file}`],
      { maxBuffer: 128 * 1024, timeout: 15_000, env: { ...process.env, GIT_NO_LAZY_FETCH: '1' } },
    );
    const actual = readFileSync(
      new URL(
        `../${local}/${file === 'protocol.schema.json' ? 'pcx86-abi3-' : ''}${file}`,
        import.meta.url,
      ),
    );
    if (file === 'fixtures.json') {
      // B5f.5-R1 extends the fork fixtures with the two app-side conditional commands.
      const fixture = JSON.parse(expected);
      fixture.postInitializePayloads = {
        ...fixture.postInitializePayloads,
        audio: { muted: false, volume: 75 },
        mountOptical: { id: 'fixture-cd', size: 65536 },
      };
      assert.deepEqual(JSON.parse(actual), fixture, `PCjs exhaustive fixture differs: ${file}`);
    } else assert(actual.equals(expected), `PCjs contract differs: ${file}`);
  }
}
const generatedSchema = execFileSync(
  'git',
  [
    '--no-replace-objects',
    '-C',
    pcjs,
    'show',
    `${revision}:tools/emucat-runtime/construction/fixtures/schema-v2.json`,
  ],
  { maxBuffer: 128 * 1024, timeout: 15_000, env: { ...process.env, GIT_NO_LAZY_FETCH: '1' } },
);
assert(
  readFileSync(
    new URL('../packages/contracts/fixtures/pcx86-construction/schema-v2.json', import.meta.url),
  ).equals(generatedSchema),
  'PCjs generated construction v2 schema differs',
);
console.log(`8 ABI 3 schema and fixture files match PCjs ${revision}.`);

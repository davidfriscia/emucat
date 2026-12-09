import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const [, , pcjs] = process.argv;
assert(
  pcjs && process.argv.length === 3,
  'Usage: node scripts/check-pcx86-abi3-contracts.mjs PCJS_CHECKOUT',
);
const revision = '2aecac98c856c9de56567b8a1e8ffee1f9bcf906';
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
    assert(
      readFileSync(
        new URL(
          `../${local}/${file === 'protocol.schema.json' ? 'pcx86-abi3-' : ''}${file}`,
          import.meta.url,
        ),
      ).equals(expected),
      `PCjs contract differs: ${file}`,
    );
  }
}
console.log('7 ABI 3 schema and fixture files match the pinned PCjs revision.');

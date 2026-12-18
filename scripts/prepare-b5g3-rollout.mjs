import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { releaseDescriptor, verifyIntegrationBundle } from '../deploy/bin/deployment.mjs';

const [baselinePath, reviewPath, firmwarePath, pinPath, impact, outputPath] = process.argv.slice(2);
assert(
  outputPath && /^[a-f0-9]{64}$/.test(impact),
  'Usage: node scripts/prepare-b5g3-rollout.mjs BASELINE_REVIEW EXACT_NEW_REVIEW FIRMWARE_BUNDLE PIN REVISION_IMPACT_SHA256 PRIVATE_OUTPUT',
);
const repo = fileURLToPath(new URL('../', import.meta.url));
const out = await realpath(dirname(resolve(outputPath)));
const local = relative(await realpath(repo), out);
assert(
  isAbsolute(local) ||
    local === '..' ||
    local.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`),
  'Keep the private integration bundle outside the repository',
);
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const readJson = async (path) => JSON.parse(await readFile(path, 'utf8'));
const approval = await readJson(new URL('../deploy/firmware-library-bundle.json', import.meta.url));
const pin = await readJson(pinPath);
const baseline = await readJson(baselinePath);
assert.deepEqual(pin.constructionVersions, [1, 2]);
assert.equal(
  baseline.archiveSha256,
  '178bcba9caaf38221edd1fda8dad76c5a87e1765229d37a4a3d9e13edf76f97f',
);
assert.notEqual(pin.archiveSha256, baseline.archiveSha256);
const review = await readFile(reviewPath);
const firmware = await readFile(firmwarePath);
assert.equal(firmware.byteLength, approval.bytes);
assert.equal(sha256(firmware), approval.sha256);
const candidate = JSON.parse(review);
const scope = ({ profileId, revision, tupleId, definitionDigest, level }) =>
  `${profileId}/${revision}/${tupleId}/${definitionDigest}/${level}`;
assert.equal(baseline.entries.length, 44);
assert.equal(candidate.entries.length, 44);
assert.deepEqual(candidate.entries.map(scope).sort(), baseline.entries.map(scope).sort());
const evidence = new Set(baseline.entries.map(({ evidenceSha256 }) => evidenceSha256));
for (const entry of candidate.entries) {
  assert.equal(entry.result, 'passed');
  assert(
    !evidence.has(entry.evidenceSha256),
    'A prior runtime evidence record cannot be relabeled',
  );
}
const validated = candidate.entries.filter(({ level }) => level === 'L3').length;
const combined = Buffer.from(
  JSON.stringify({
    version: 1,
    qualification: review.toString('base64'),
    firmware: firmware.toString('base64'),
  }),
);
const descriptor = releaseDescriptor({
  version: 1,
  release: 'B5g.3',
  packageSha256: sha256(review),
  revisionImpactSha256: impact,
  experimental: 44 - validated,
  validated,
  additions: [],
  integrationBundle: { sha256: sha256(combined), firmwareSha256: approval.sha256 },
});
verifyIntegrationBundle(combined, descriptor, pin, approval);
await writeFile(outputPath, combined, { flag: 'wx', mode: 0o600 });
console.log(JSON.stringify({ bytes: combined.length, descriptor }, null, 2));

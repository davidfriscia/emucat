// Run via stdin from compose-smoke.sh, in the running final API image, as its application user.
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import console from 'node:console';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { canonicalPcx86Json } from '@emucat/contracts';

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const seal = (body, key) => ({ ...body, [key]: sha256(canonicalPcx86Json(body)) });
const run = (entry, args = [], input) =>
  JSON.parse(
    execFileSync(process.execPath, [`dist/browser-construction/${entry}.js`, ...args], {
      input,
      encoding: 'utf8',
      timeout: 15_000,
    }),
  );

const work = await mkdtemp('/tmp/emucat-construction-smoke-');
try {
  const empty = {
    format: 'emucat.pcx86.catalog-snapshot',
    version: 1,
    imports: [],
    tuples: [],
    memberships: [],
    firmware: [],
    disks: [],
  };
  assert.deepEqual(run('inventory-export-cli'), seal(empty, 'snapshotSha256'));

  const sourceRoot = 'machines/pcx86/example/machine.xml';
  const sourceRevision = '7461b71afee6af4ff997d65602ef33b9d9ad28f4';
  const sourceRepository = 'davidfriscia/pcjs';
  const bios = 'machines/pcx86/example/bios.json5';
  const font = 'machines/pcx86/ibm/video/cga/IBM-CGA.json5';
  const xml = `<machine id="test" type="pcx86">
    <computer id="computer"/><cpu id="cpu" model="8088"/>
    <ram id="ramLow" addr="0" size="0xa0000" test="false"/>
    <rom id="romBIOS" addr="0xfe000" size="0x2000" file="/${bios}"/>
    <video id="videoCGA" model="cga" screenWidth="640" screenHeight="400" fontROM="/${font}"/>
    <chipset id="chipset" model="5150" sw1="01001001" sw2="10011000"/>
    <keyboard id="kbd" model="us83"/><fdc id="fdc"/>
  </machine>`;
  const xmlFile = join(work, sourceRoot);
  await mkdir(dirname(xmlFile), { recursive: true });
  await writeFile(xmlFile, xml);
  await writeFile(
    join(work, 'pcx86-source.json'),
    JSON.stringify({
      repository: sourceRepository,
      revision: sourceRevision,
      xml: [{ path: sourceRoot, sha256: sha256(xml) }],
      assets: [{ path: bios }, { path: font }],
    }),
  );
  const projection = run('cli', [
    '--snapshot',
    work,
    '--revision',
    sourceRevision,
    '--compiler',
    '1.0.0',
    '--root',
    sourceRoot,
  ]);
  assert.equal(projection.status, 'fully-projected');
  assert.equal(projection.definition.source.root, sourceRoot);
  console.log('  verified packaged XML compiler and snapshot exporter');

  const original = '{bytes: [0x12, 0x34,],}';
  const asset = {
    tupleId: `config-${'b'.repeat(20)}`,
    assetId: `firmware-${'a'.repeat(32)}`,
    ordinal: 0,
    sourcePath: bios,
    sourceRevision,
    retired: 0,
    format: 'json5',
    originalSha256: sha256(original),
    originalBytes: Buffer.byteLength(original),
    decodedSha256: sha256(Buffer.from([0x12, 0x34])),
    decodedBytes: 2,
  };
  const snapshot = seal({ ...empty, firmware: [asset] }, 'snapshotSha256');
  const snapshotPath = join(work, 'audit.json');
  await writeFile(snapshotPath, JSON.stringify(snapshot));
  const originals = join(work, 'firmware', 'originals');
  await mkdir(originals, { recursive: true });
  const originalPath = join(originals, asset.originalSha256);
  await writeFile(originalPath, original);
  const audit = () => run('cli', ['audit-inventory-firmware', snapshotPath, work]);
  assert.deepEqual(audit(), {
    format: 'emucat.pcx86.catalog-firmware-audit',
    version: 1,
    snapshotSha256: snapshot.snapshotSha256,
    distinctAssets: 1,
    uses: [
      {
        tupleId: asset.tupleId,
        ordinal: 0,
        assetId: asset.assetId,
        originalSha256: asset.originalSha256,
        decodedSha256: asset.decodedSha256,
        status: 'verified',
      },
    ],
  });
  await writeFile(originalPath, '{bytes: [0x12, 0x35,],}');
  assert.equal(audit().uses[0].status, 'integrity-failed');
  console.log('  verified original and decoded firmware, and detected altered bytes');

  const { digest } = projection.definition;
  const pkg = seal(
    {
      format: 'emucat.pcx86.construction-inventory',
      version: 1,
      sourceRepository,
      sourceRevision,
      compilerVersion: '1.0.0',
      inventory: [{ root: sourceRoot, status: 'fully-projected', digest }],
      definitions: [projection.definition],
    },
    'packageSha256',
  );
  const pkgPath = join(work, 'construction.json');
  const serialized = JSON.stringify(pkg);
  await writeFile(pkgPath, serialized);
  assert.equal(run('cli', ['verify-package', pkgPath]).packageSha256, pkg.packageSha256);
  const imported = {
    packageSha256: pkg.packageSha256,
    definitions: 1,
    inserted: 1,
    recorded: 1,
    attached: 0,
  };
  assert.deepEqual(run('import-cli', ['--expect', pkg.packageSha256], serialized), imported);
  assert.deepEqual(run('import-cli', ['--expect', pkg.packageSha256], serialized), {
    ...imported,
    inserted: 0,
    recorded: 0,
  });
  console.log('  verified production package import and no-op retry');
} finally {
  await rm(work, { recursive: true, force: true });
}

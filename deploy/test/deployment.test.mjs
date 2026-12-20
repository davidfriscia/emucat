import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import process from 'node:process';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, URL } from 'node:url';
import { test } from 'node:test';
import {
  releaseDescriptor,
  buildCumulativeBundle,
  cumulativeImportPlan,
  matchesTestQualificationReceipt,
  verifyCatalog,
  verifyCatalogBundle,
  verifyCumulativeBundle,
  verifyIntegrationBundle,
  verifyPackage,
} from '../bin/deployment.mjs';

const digest = (char) => char.repeat(64);
const hash = (value) => createHash('sha256').update(value).digest('hex');
const originalBundle = process.env.EMUCAT_TEST_PRIVATE_INTEGRATION_BUNDLE;
const review = {
  profileId: `profile-${'c'.repeat(20)}`,
  revision: 1,
  tupleId: `config-${'d'.repeat(20)}`,
  definitionDigest: digest('e'),
  evidenceSha256: digest('f'),
  level: 'L3',
  result: 'passed',
  firmware: [],
};
const pin = { archiveSha256: digest('a'), profile: { sha256: digest('b') } };
const evidence = {
  format: 'emucat.pcx86.qualification-review',
  version: 1,
  archiveSha256: pin.archiveSha256,
  profileSha256: pin.profile.sha256,
  entries: [review],
};
const bytes = Buffer.from(JSON.stringify(evidence));
const descriptor = releaseDescriptor({
  version: 1,
  release: 'test-release',
  packageSha256: createHash('sha256').update(bytes).digest('hex'),
  revisionImpactSha256: digest('9'),
  experimental: 0,
  validated: 1,
  additions: [`${review.profileId}/${review.revision}/${review.tupleId}`],
});

test('a production-only bundle does not invalidate the test qualification receipt', () => {
  const cumulativeBundle = {
    sha256: digest('1'),
    environment: 'production',
    hostname: 'moon',
    baselineCommit: '1'.repeat(40),
    baselineSchema: '0032_browser_server_media',
    hardwareSha256: null,
    constructionFileSha256: digest('2'),
    constructionSha256: digest('3'),
    firmwareSha256: null,
    existingDraftScopes: descriptor.additions,
  };
  const receipt = { ...descriptor, additions: [] };
  const target = { ...receipt, cumulativeBundle };
  assert.equal(matchesTestQualificationReceipt(receipt, target), true);
  assert.equal(
    matchesTestQualificationReceipt(receipt, { ...target, revisionImpactSha256: digest('0') }),
    false,
  );
  assert.equal(
    matchesTestQualificationReceipt(receipt, {
      ...target,
      cumulativeBundle: { ...cumulativeBundle, environment: 'test' },
    }),
    false,
  );
  assert.throws(
    () =>
      verifyPackage(
        bytes,
        releaseDescriptor({
          ...target,
          cumulativeBundle: {
            ...cumulativeBundle,
            existingDraftScopes: [`${review.profileId}/2/${review.tupleId}`],
          },
        }),
        pin,
      ),
    /approved scopes/,
  );
});

test('rejects changed package bytes or a different pinned runtime', () => {
  assert.deepEqual(verifyPackage(bytes, descriptor, pin), evidence);
  assert.throws(
    () => verifyPackage(Buffer.concat([bytes, Buffer.from('\n')]), descriptor, pin),
    /checksum mismatch/,
  );
  assert.throws(
    () => verifyPackage(bytes, descriptor, { ...pin, archiveSha256: digest('0') }),
    /runtime pin/,
  );
});

test('stages the exact approved firmware bytes and refuses changed or reused staging', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'emucat-firmware-bundle-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const descriptor = join(directory, 'approval.json');
  const output = join(directory, 'private.json');
  const content = Buffer.from('synthetic firmware bundle fixture');
  const expected = createHash('sha256').update(content).digest('hex');
  writeFileSync(
    descriptor,
    JSON.stringify({ target: 'MARS', bytes: content.length, sha256: expected }),
  );
  const helper = fileURLToPath(new URL('../bin/deployment.mjs', import.meta.url));
  const stage = (input) =>
    spawnSync(process.execPath, [helper, 'firmware-bundle', descriptor, '-', output], {
      input,
      encoding: 'utf8',
    });
  assert.equal(stage(Buffer.from(content).fill(0)).status, 1);
  assert.equal(existsSync(output), false);
  const result = stage(content);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), expected);
  assert.deepEqual(readFileSync(output), content);
  const alreadyStaged = stage(content);
  assert.equal(alreadyStaged.status, 2);
  assert.match(alreadyStaged.stderr, /Deployment I\/O failed: open \(EEXIST\)/);
});

function streamFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'emucat-deployment-stream-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test(
  'reads fragmented release input through a Linux nonblocking pipe under backpressure',
  { skip: process.platform !== 'linux', timeout: 15_000 },
  async (t) => {
    const root = streamFixture(t);
    const save = (name, value) => {
      const path = join(root, name);
      writeFileSync(path, JSON.stringify(value), { mode: 0o600 });
      return path;
    };
    const firmware = Buffer.alloc(14 * 1024 * 1024, 0x52);
    const packed = Buffer.from(
      JSON.stringify({
        version: 1,
        qualification: bytes.toString('base64'),
        firmware: firmware.toString('base64'),
      }),
    );
    const expected = save('descriptor.json', {
      ...descriptor,
      integrationBundle: { sha256: hash(packed), firmwareSha256: hash(firmware) },
    });
    const approval = save('firmware-approval.json', {
      target: 'MARS',
      bytes: firmware.length,
      sha256: hash(firmware),
    });
    const runtime = save('pin.json', pin);
    await verifyFragmentedIntegration(t, root, packed, expected, runtime, approval);
    assert.deepEqual(readFileSync(join(root, 'package.json')), bytes);
    assert.equal(hash(readFileSync(join(root, 'firmware.json'))), hash(firmware));
  },
);

test(
  'stages the exact approved private integration bundle over the same fragmented pipe',
  { skip: process.platform !== 'linux' || !originalBundle, timeout: 15_000 },
  async (t) => {
    const root = streamFixture(t);
    const deployFile = (name) => fileURLToPath(new URL(`../${name}`, import.meta.url));
    const expected = deployFile('release-qualification.json');
    const runtime = deployFile('browser-construction-runtime-pin.json');
    const approval = deployFile('firmware-library-bundle.json');
    const release = JSON.parse(readFileSync(expected, 'utf8'));
    const packed = readFileSync(originalBundle);
    assert.equal(hash(packed), release.integrationBundle.sha256);
    await verifyFragmentedIntegration(t, root, packed, expected, runtime, approval);
    assert.equal(hash(readFileSync(join(root, 'package.json'))), release.packageSha256);
    assert.equal(
      hash(readFileSync(join(root, 'firmware.json'))),
      release.integrationBundle.firmwareSha256,
    );
  },
);

async function verifyFragmentedIntegration(t, root, packed, expected, runtime, approval) {
  const preload = join(root, 'nonblocking.mjs');
  writeFileSync(
    preload,
    `
    import { readFileSync } from 'node:fs';
    process.stdin.resume();
    process.stdin.pause();
    const flags = parseInt(/flags:\\s+(\\d+)/.exec(readFileSync('/proc/self/fdinfo/0', 'utf8'))[1], 8);
    if (!(flags & 0o4000)) throw new Error('Expected nonblocking input');
    console.error('nonblocking stdin ready');
  `,
  );
  const helper = fileURLToPath(new URL('../bin/deployment.mjs', import.meta.url));
  const child = spawn(
    process.execPath,
    ['--import', preload, helper, 'integration-bundle', expected, '-', runtime, approval, root],
    { stdio: ['pipe', 'ignore', 'pipe'] },
  );
  t.after(() => {
    if (child.exitCode === null) child.kill();
  });
  let diagnostics = '';
  let drains = 0;
  const closed = once(child, 'close');
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (text) => {
    diagnostics += text;
  });
  child.stdin.on('drain', () => {
    drains += 1;
  });
  await Promise.race([once(child.stderr, 'data'), closed]);
  async function* fragments() {
    // Let the reader reach an empty pipe, then feed uneven chunks larger than its write queue.
    await delay(50);
    yield packed.subarray(0, 37);
    await delay(30);
    for (let offset = 37; offset < packed.length; offset += 132_379)
      yield packed.subarray(offset, offset + 132_379);
  }
  const sent = await pipeline(Readable.from(fragments()), child.stdin).then(
    () => null,
    (err) => err,
  );
  assert.equal((await closed)[0], 0, diagnostics);
  assert.equal(sent, null);
  assert.ok(drains > 0, 'Expected input backpressure');
}

test('distinguishes a missing input stream, size limits and invalid checksums', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'emucat-deployment-stream-errors-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const expected = join(dir, 'descriptor.json');
  const runtime = join(dir, 'pin.json');
  writeFileSync(expected, JSON.stringify(descriptor));
  writeFileSync(runtime, JSON.stringify(pin));
  const helper = fileURLToPath(new URL('../bin/deployment.mjs', import.meta.url));
  const verify = (input) =>
    spawnSync(process.execPath, [helper, 'package', expected, '-', runtime], {
      input,
      encoding: 'utf8',
    });
  const absent = verify(Buffer.alloc(0));
  assert.equal(absent.status, 2);
  assert.match(absent.stderr, /Deployment I\/O failed: Private input stream ended/);
  const oversized = verify(Buffer.alloc(1024 * 1024 + 1));
  assert.equal(oversized.status, 1);
  assert.match(oversized.stderr, /verification failed: .*exceeds the input limit/);
  const invalid = verify(Buffer.from('{}'));
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /verification failed: .*checksum mismatch/);
  for (const result of [absent, oversized, invalid]) assert.equal(result.stdout, '');
});

test('rejects a matching tuple with an unexpected attachment or retired revision', () => {
  const snapshot = {
    format: 'emucat.pcx86.catalog-snapshot',
    version: 1,
    memberships: [{ ...review, state: 'draft', attachedDigest: review.definitionDigest }],
  };
  verifyCatalog(snapshot, evidence, descriptor);
  snapshot.memberships[0].attachedDigest = digest('8');
  assert.throws(() => verifyCatalog(snapshot, evidence, descriptor), /membership does not match/);
  snapshot.memberships[0].attachedDigest = review.definitionDigest;
  snapshot.memberships[0].state = 'retired';
  assert.throws(() => verifyCatalog(snapshot, evidence, descriptor), /membership does not match/);
});

test('binds managed catalog inputs to a single exact private bundle', () => {
  const hash = (data) => createHash('sha256').update(data).digest('hex');
  const hardware = Buffer.from('catalog fixture');
  const construction = Buffer.from(JSON.stringify({ packageSha256: digest('1') }));
  const packed = Buffer.from(
    JSON.stringify({
      version: 1,
      hardware: hardware.toString('base64'),
      construction: construction.toString('base64'),
      qualification: bytes.toString('base64'),
    }),
  );
  const release = releaseDescriptor({
    ...descriptor,
    catalogImports: {
      bundleSha256: hash(packed),
      hardwareSha256: hash(hardware),
      constructionFileSha256: hash(construction),
      constructionSha256: digest('1'),
    },
  });

  test('binds an integrated B5g delivery to both the exact review and private firmware', () => {
    const hash = (input) => createHash('sha256').update(input).digest('hex');
    const firmware = Buffer.from('synthetic firmware input');
    const packed = Buffer.from(
      JSON.stringify({
        version: 1,
        qualification: bytes.toString('base64'),
        firmware: firmware.toString('base64'),
      }),
    );
    const release = releaseDescriptor({
      ...descriptor,
      integrationBundle: { sha256: hash(packed), firmwareSha256: hash(firmware) },
    });
    const approval = { target: 'MARS', sha256: hash(firmware), bytes: firmware.length };
    assert.deepEqual(verifyIntegrationBundle(packed, release, pin, approval), {
      qualification: bytes,
      firmware,
    });
    assert.throws(
      () => verifyIntegrationBundle(packed, release, pin, { ...approval, target: 'MOON' }),
      /approved MARS/,
    );
    assert.throws(
      () => verifyIntegrationBundle(packed, release, pin, { ...approval, bytes: 42 }),
      /size mismatch/,
    );
    assert.throws(
      () =>
        verifyIntegrationBundle(Buffer.concat([packed, Buffer.from('\n')]), release, pin, approval),
      /checksum mismatch/,
    );
  });
  assert.deepEqual(verifyCatalogBundle(packed, release, pin), {
    hardware,
    construction,
    qualification: bytes,
  });
  assert.throws(() => verifyCatalogBundle(packed, descriptor, pin), /checksum mismatch/);
  assert.throws(
    () =>
      verifyCatalogBundle(
        packed,
        {
          ...release,
          catalogImports: { ...release.catalogImports, hardwareSha256: digest('2') },
        },
        pin,
      ),
    /input checksum mismatch/,
  );

  const empty = { format: 'emucat.pcx86.catalog-snapshot', version: 1, memberships: [] };
  verifyCatalog(empty, evidence, release, true);
  assert.throws(() => verifyCatalog(empty, evidence, release), /membership does not match/);
  assert.throws(
    () => verifyCatalog(empty, evidence, descriptor, true),
    /membership does not match/,
  );
  assert.throws(
    () =>
      verifyCatalog(
        { ...empty, memberships: [{ ...review, state: 'draft', attachedDigest: digest('0') }] },
        evidence,
        release,
        true,
      ),
    /membership does not match/,
  );
});

test('binds a cumulative private bundle to its target, baseline and optional component digests', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'emucat-cumulative-bundle-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const save = (name, value) => {
    const path = join(directory, name);
    writeFileSync(path, value, { mode: 0o600 });
    return path;
  };
  const hardware = Buffer.from(
    JSON.stringify({ version: 2, source: { commit: '2'.repeat(40) }, inventory: {} }),
  );
  const hardware2 = Buffer.from(
    JSON.stringify({ version: 2, source: { commit: '3'.repeat(40) }, inventory: {} }),
  );
  const construction = Buffer.from(
    JSON.stringify({ sourceRevision: '4'.repeat(40), packageSha256: digest('8') }),
  );
  const firmware = Buffer.from(
    JSON.stringify({
      format: 'emucat.firmware-library',
      version: 2,
      target: {
        environment: 'production',
        hostname: 'moon',
        baselineCommit: '1'.repeat(40),
        baselineSchema: '0032_browser_server_media',
        release: 'B5g4',
      },
      entries: [],
    }),
  );
  const built = buildCumulativeBundle({
    environment: 'production',
    hostname: 'moon',
    baselineCommit: '1'.repeat(40),
    baselineSchema: '0032_browser_server_media',
    release: 'B5g4',
    qualification: save('qualification.json', bytes),
    hardware: [save('hardware.json', hardware), save('hardware-2.json', hardware2)],
    construction: [save('construction.json', construction)],
    firmware: save('firmware.json', firmware),
  });
  const release = releaseDescriptor({
    ...descriptor,
    release: 'B5g4',
    integrationBundle: { sha256: digest('6'), firmwareSha256: digest('7') },
    cumulativeBundle: built.approval,
  });
  const staged = verifyCumulativeBundle(
    built.content,
    release,
    pin,
    { environment: 'production', hostname: 'moon' },
    { commit: '1'.repeat(40), schema: '0032_browser_server_media' },
  );
  assert.deepEqual(
    staged.hardwarePackages.map((item) => item.content),
    [hardware, hardware2],
  );
  assert.deepEqual(
    staged.constructionPackages.map((item) => item.content),
    [construction],
  );
  assert.deepEqual(staged.firmware, firmware);
  assert.deepEqual(staged.qualification, bytes);
  assert.throws(
    () =>
      verifyCumulativeBundle(
        built.content,
        release,
        pin,
        { environment: 'production', hostname: 'mars' },
        { commit: '1'.repeat(40), schema: '0032_browser_server_media' },
      ),
    /target or production baseline/,
  );
  assert.throws(
    () =>
      verifyCumulativeBundle(
        built.content,
        release,
        pin,
        { environment: 'production', hostname: 'moon' },
        { commit: '2'.repeat(40), schema: '0032_browser_server_media' },
      ),
    /target or production baseline/,
  );
  assert.throws(
    () =>
      verifyCumulativeBundle(
        Buffer.concat([built.content, Buffer.from('\n')]),
        release,
        pin,
        { environment: 'production', hostname: 'moon' },
        { commit: '1'.repeat(40), schema: '0032_browser_server_media' },
      ),
    /approved checksum/,
  );
});

test(
  'stages the exact cumulative bundle over a fragmented Linux pipe',
  { skip: process.platform !== 'linux', timeout: 15_000 },
  async (t) => {
    const root = streamFixture(t);
    const save = (name, value) => {
      const path = join(root, name);
      writeFileSync(path, value, { mode: 0o600 });
      return path;
    };
    const hardware = Buffer.from(
      JSON.stringify({
        version: 2,
        source: { commit: '5'.repeat(40) },
        payload: 'x'.repeat(5 * 1024 * 1024),
      }),
    );
    const construction = Buffer.from(
      JSON.stringify({ sourceRevision: '6'.repeat(40), packageSha256: digest('8') }),
    );
    const built = buildCumulativeBundle({
      environment: 'production',
      hostname: 'moon',
      baselineCommit: '1'.repeat(40),
      baselineSchema: '0032_browser_server_media',
      release: 'B5g4',
      qualification: save('qualification-input.json', bytes),
      hardware: save('hardware-input.json', hardware),
      construction: save('construction-input.json', construction),
    });
    const release = releaseDescriptor({
      ...descriptor,
      release: 'B5g4',
      cumulativeBundle: built.approval,
    });
    const releasePath = save('release.json', JSON.stringify(release));
    const pinPath = save('pin.json', JSON.stringify(pin));
    const output = join(root, 'staged');
    const helper = fileURLToPath(new URL('../bin/deployment.mjs', import.meta.url));
    mkdirSync(output, { mode: 0o700 });
    const preload = save(
      'nonblocking.mjs',
      `
        import { readFileSync } from 'node:fs';
        process.stdin.resume();
        process.stdin.pause();
        const flags = parseInt(/flags:\\s+(\\d+)/.exec(readFileSync('/proc/self/fdinfo/0', 'utf8'))[1], 8);
        if (!(flags & 0o4000)) throw new Error('Expected nonblocking input');
        console.error('nonblocking stdin ready');
      `,
    );
    const child = spawn(
      process.execPath,
      [
        '--import',
        preload,
        helper,
        'cumulative-bundle',
        releasePath,
        '-',
        pinPath,
        'production',
        'moon',
        '1'.repeat(40),
        '0032_browser_server_media',
        output,
      ],
      { stdio: ['pipe', 'ignore', 'pipe'] },
    );
    t.after(() => {
      if (child.exitCode === null) child.kill();
    });
    let diagnostics = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (text) => {
      diagnostics += text;
    });
    const closed = once(child, 'close');
    await Promise.race([once(child.stderr, 'data'), closed]);
    async function* fragments() {
      await delay(50);
      yield built.content.subarray(0, 37);
      await delay(30);
      for (let offset = 37; offset < built.content.length; offset += 132_379)
        yield built.content.subarray(offset, offset + 132_379);
    }
    const sent = await pipeline(Readable.from(fragments()), child.stdin).then(
      () => null,
      (error) => error,
    );
    const [code, signal] = await closed;
    assert.equal(sent, null, String(sent));
    assert.equal(code, 0, `${signal ?? ''} ${diagnostics}`);
    assert.deepEqual(readFileSync(join(output, 'qualification.json')), bytes);
    assert.deepEqual(readFileSync(join(output, 'hardware-0.json')), hardware);
    assert.deepEqual(readFileSync(join(output, 'construction-0.json')), construction);
    assert.equal(existsSync(join(output, 'cumulative-hardware-set.json')), true);
    assert.equal(existsSync(join(output, 'cumulative-construction-set.json')), true);
  },
);

test('preflights missing cumulative catalog dependencies against exact planned imports', () => {
  const sourceRevision = '7'.repeat(40);
  const sourceTuple = `config-${'1'.repeat(20)}`;
  const tupleId = `config-${hash(Buffer.from(`${sourceRevision}:${sourceTuple}`)).slice(0, 20)}`;
  const firmwarePath = 'machines/pcx86/example/rom.bin';
  const firmwareId = `firmware-${hash(Buffer.from(`${sourceRevision}:${firmwarePath}`)).slice(0, 32)}`;
  const hardware = {
    sourceRevision,
    data: {
      inventory: {
        'hardware-configurations': [
          {
            id: sourceTuple,
            normalized_profile: review.profileId,
            firmware: [firmwarePath],
            hdc: [{ table: 'AT', drives: [{ type: 2 }] }],
          },
        ],
        'firmware-assets': [
          {
            path: firmwarePath,
            original_sha256: digest('2'),
            decoded_sha256: digest('3'),
          },
        ],
        'hard-disk-geometries': [{ id: 'at-type-2' }],
      },
    },
  };
  const construction = {
    sourceRevision,
    data: {
      crosswalk: [
        {
          definitionDigest: review.definitionDigest,
          attach: {
            profileId: review.profileId,
            revision: review.revision,
            tupleId,
          },
        },
      ],
    },
  };
  const planned = cumulativeImportPlan([hardware], [construction]);
  const plannedEvidence = {
    entries: [
      {
        ...review,
        tupleId,
        firmware: [
          {
            assetId: firmwareId,
            originalSha256: digest('2'),
            decodedSha256: digest('3'),
          },
        ],
        diskTemplateId: 'at-type-2',
      },
    ],
  };
  const release = { additions: [], cumulativeBundle: { constructionFileSha256: digest('4') } };
  const emptySnapshot = {
    format: 'emucat.pcx86.catalog-snapshot',
    version: 1,
    memberships: [],
    firmware: [],
    disks: [],
  };
  assert.doesNotThrow(() => verifyCatalog(emptySnapshot, plannedEvidence, release, true, planned));
  assert.throws(
    () => verifyCatalog(emptySnapshot, plannedEvidence, release, true),
    /membership does not match/,
  );
  assert.throws(
    () =>
      verifyCatalog(emptySnapshot, plannedEvidence, release, true, {
        ...planned,
        firmware: [],
      }),
    /firmware does not match/,
  );
  assert.throws(
    () =>
      verifyCatalog(emptySnapshot, plannedEvidence, release, true, {
        ...planned,
        disks: [],
      }),
    /disk does not match/,
  );

  const sibling = {
    ...review,
    tupleId: `config-${'1'.repeat(20)}`,
    definitionDigest: digest('8'),
    evidenceSha256: digest('7'),
    firmware: [],
    diskTemplateId: undefined,
  };
  const importedEvidence = { entries: [...plannedEvidence.entries, sibling] };
  const importedSnapshot = {
    ...emptySnapshot,
    memberships: [plannedEvidence.entries[0], sibling].map((entry) => ({
      profileId: entry.profileId,
      revision: entry.revision,
      tupleId: entry.tupleId,
      state: 'draft',
      attachedDigest: entry.definitionDigest,
    })),
    firmware: planned.firmware,
    disks: planned.disks,
  };
  assert.deepEqual(
    verifyCatalog(importedSnapshot, importedEvidence, release, false, planned),
    importedEvidence.entries.map(
      (entry) => `${entry.profileId}/${entry.revision}/${entry.tupleId}`,
    ),
  );
  const releaseRevision = {
    additions: [],
    cumulativeBundle: {
      existingDraftScopes: [`${review.profileId}/${review.revision}/${tupleId}`],
    },
  };
  assert.throws(
    () => verifyCatalog(importedSnapshot, importedEvidence, releaseRevision),
    /membership does not match/,
  );
  assert.deepEqual(
    verifyCatalog(importedSnapshot, importedEvidence, releaseRevision, false, {
      ...planned,
      memberships: new Map(),
    }),
    importedEvidence.entries.map(
      (entry) => `${entry.profileId}/${entry.revision}/${entry.tupleId}`,
    ),
  );
  assert.throws(
    () =>
      verifyCatalog(
        { ...importedSnapshot, firmware: [] },
        importedEvidence,
        release,
        false,
        planned,
      ),
    /firmware does not match/,
  );
  assert.throws(
    () =>
      verifyCatalog(
        {
          ...importedSnapshot,
          memberships: importedSnapshot.memberships.map((item, index) =>
            index === 1 ? { ...item, attachedDigest: digest('0') } : item,
          ),
        },
        importedEvidence,
        release,
        false,
        planned,
      ),
    /membership does not match/,
  );
  assert.throws(
    () =>
      verifyCatalog(importedSnapshot, importedEvidence, release, false, {
        ...planned,
        tupleProfiles: new Map([[tupleId, `profile-${'1'.repeat(20)}`]]),
      }),
    /membership does not match/,
  );

  const unplanned = {
    ...sibling,
    profileId: `profile-${'2'.repeat(20)}`,
    tupleId: `config-${'3'.repeat(20)}`,
  };
  assert.throws(
    () =>
      verifyCatalog(
        {
          ...importedSnapshot,
          memberships: [
            ...importedSnapshot.memberships,
            {
              profileId: unplanned.profileId,
              revision: unplanned.revision,
              tupleId: unplanned.tupleId,
              state: 'draft',
              attachedDigest: unplanned.definitionDigest,
            },
          ],
        },
        { entries: [...importedEvidence.entries, unplanned] },
        release,
        false,
        planned,
      ),
    /membership does not match/,
  );
  assert.throws(
    () =>
      verifyCatalog(importedSnapshot, importedEvidence, release, false, {
        ...planned,
        memberships: new Map([[`${review.profileId}/${review.revision}/${tupleId}`, digest('0')]]),
      }),
    /membership does not match/,
  );
});

test('does not follow a private package symlink', { skip: process.platform === 'win32' }, (t) => {
  const root = mkdtempSync(join(tmpdir(), 'emucat-deployment-input-'));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const path = join(root, 'package.json');
  writeFileSync(path, bytes, { mode: 0o600 });
  const symlink = join(root, 'link.json');
  symlinkSync(path, symlink);
  const helper = fileURLToPath(new URL('../bin/deployment.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [helper, 'input', symlink]);
  assert.equal(result.status, 2);
  assert.match(result.stderr.toString(), /Deployment I\/O failed: open \(ELOOP\)/);
  assert.equal(result.stdout.length, 0);
});

test('a refused managed import cannot continue to qualification publication', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'emucat-deployment-catalog-'));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  for (const name of ['hardware', 'construction']) writeFileSync(join(root, `${name}.json`), '{}');
  const shellPath = (path) => path.replaceAll('\\', '/');
  const helper = fileURLToPath(new URL('../bin/deployment.sh', import.meta.url));
  const script = `
    set -Eeuo pipefail
    source "$1"
    CATALOG_STAGED=$2
    CATALOG_IMPORT_DIGESTS=(first second)
    TARGET=fixture
    QUALIFICATION_REQUIRED=1
    compose_for() {
      local arg
      for arg in "$@"; do
        case "$arg" in
          dist/browser-library/hardware/cli.js) printf 'hardware\\n'; return 0 ;;
          dist/browser-construction/import-cli.js) printf 'construction\\n'; return 1 ;;
        esac
      done
      printf 'unexpected publication\\n'
    }
    fail() { printf '%s\\n' "$1" >&2; exit 9; }
    managed_qualification
  `;
  const result = spawnSync('bash', ['-c', script, 'test', shellPath(helper), shellPath(root)], {
    encoding: 'utf8',
  });
  if (result.error?.code === 'ENOENT') return t.skip('Bash is not installed');
  assert.equal(result.status, 9, result.stderr);
  assert.equal(result.stderr.trim(), 'catalog_import_failed');
  assert.equal(result.stdout, '');
});

test('imports every cumulative hardware package before construction and stops on refusal', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'emucat-deployment-cumulative-import-'));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  for (const [name, value] of [
    ['hardware-0.json', 'hardware one'],
    ['hardware-1.json', 'hardware two'],
    ['construction-0.json', 'construction one'],
  ])
    writeFileSync(join(root, name), value);
  for (const [name, value] of [
    ['hardware-0.sha256', digest('1')],
    ['hardware-1.sha256', digest('2')],
    ['construction-0.sha256', digest('3')],
  ])
    writeFileSync(join(root, name), `${value}\n`);
  const shellPath = (path) => path.replaceAll('\\', '/');
  const helper = fileURLToPath(new URL('../bin/deployment.sh', import.meta.url));
  const log = join(root, 'imports.log');
  const script = `
    set -Eeuo pipefail
    source "$1"
    CATALOG_STAGED=$2
    CALL_LOG=$3
    TARGET=fixture
    QUALIFICATION_REQUIRED=1
    compose_for() {
      local arg previous='' expect='' command=''
      for arg in "$@"; do
        [[ $previous == --expect ]] && expect=$arg
        case "$arg" in
          dist/browser-library/hardware/cli.js) command=hardware ;;
          dist/browser-construction/import-cli.js) command=construction ;;
        esac
        previous=$arg
      done
      case "$command" in
        hardware) printf 'hardware:%s\\n' "$expect" >>"$CALL_LOG"; return 0 ;;
        construction) printf 'construction:%s\\n' "$expect" >>"$CALL_LOG"; return 1 ;;
        *) printf 'unexpected publication\\n' >>"$CALL_LOG"; return 0 ;;
      esac
    }
    fail() { printf '%s\\n' "$1" >&2; exit 9; }
    managed_qualification
  `;
  const result = spawnSync(
    'bash',
    ['-c', script, 'test', shellPath(helper), shellPath(root), shellPath(log)],
    { encoding: 'utf8' },
  );
  if (result.error?.code === 'ENOENT') return t.skip('Bash is not installed');
  assert.equal(result.status, 9, result.stderr);
  assert.equal(result.stderr.trim(), 'catalog_import_failed');
  assert.equal(
    readFileSync(log, 'utf8'),
    `hardware:${digest('1')}\nhardware:${digest('2')}\nconstruction:${digest('3')}\n`,
  );
});

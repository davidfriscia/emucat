import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { after, afterEach, describe, it } from 'node:test';
import { deriveOperation } from '../src/operations.ts';
import { createHost, CTL, DB_PASSWORD, lastValue, REPOSITORY, type Host } from './harness.ts';

/**
 * emucatctl against a disposable host. Real bash, Git and flock; fake docker, mariadb and curl. Run in
 * Linux only, by `pnpm test:deploy`.
 */

const hosts: Host[] = [];
function host(): Host {
  const created = createHost();
  hosts.push(created);
  return created;
}
afterEach(() => {
  // Whatever happened, existing data is untouched and nothing destructive was ever called.
  for (const h of hosts) {
    assert.equal(readFileSync(join(h.media, 'existing-screenshot.jpg'), 'utf8'), 'precious');
    assert.equal(
      readFileSync(join(h.backups, 'manual-dump-before-install.sql.gz'), 'utf8'),
      'older backup',
    );
    for (const call of h.calls()) {
      assert.doesNotMatch(
        call,
        /\bdown\b|--volumes|\bvolume\b|\bprune\b|DROP DATABASE|\bsystem\b/,
        call,
      );
      assert.doesNotMatch(call, new RegExp(DB_PASSWORD), 'a password reached a command line');
    }
  }
});
after(() => {
  for (const h of hosts) h.cleanup();
});

function develop(h: Host): string {
  return spawnSync('git', ['-C', h.remote, 'rev-parse', 'refs/heads/develop'], {
    encoding: 'utf8',
  }).stdout.trim();
}

function update(h: Host, ...args: string[]) {
  const result = h.run('update', '--yes', ...args);
  const { id, events } = h.latestOperation();
  return { result, id, events, error: lastValue(events, 'error'), done: lastValue(events, 'done') };
}

const builds = (h: Host) => h.calls().filter((call) => call.startsWith('docker build'));
const sha256 = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');

describe('reconfigure', () => {
  it('advertises reconfigure and B5b maintenance, and requires consent and an installed release', () => {
    const h = host();
    const help = h.run('help');
    assert.match(help.stdout, /reconfigure \[api\] \[--yes\]/);
    assert.match(help.stdout, /gc-browser-media/);
    assert.match(h.run('reconfigure').stderr, /pass --yes/);
    assert.match(h.run('reconfigure', '--yes').stderr, /no release is installed/);
    assert.match(h.run('reconfigure', 'web', '--yes').stderr, /expected reconfigure/);
  });

  it('uses the installed release even when develop advanced, without building, migrating or writing release history', () => {
    const h = host();
    const released = develop(h);
    assert.equal(update(h).done, 'succeeded');
    h.commit('develop', 'Not the installed release');
    const state = readFileSync(join(h.root, 'state/current-release.json'));
    const history = readFileSync(join(h.root, 'releases/history.tsv'));
    const operations = h.latestOperation().id;
    const env = join(h.root, 'config/app.env');
    appendFileSync(env, '\nBROWSER_SERVER_PERSISTENCE_ENABLED=true\n');
    const before = h.calls().length;
    const result = h.run('reconfigure', 'api', '--yes');
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, new RegExp(`${released} is still installed and healthy`));
    assert.doesNotMatch(result.stdout + result.stderr, new RegExp(DB_PASSWORD));
    assert.match(readFileSync(join(h.fake, 'running-app-env'), 'utf8'), /PERSISTENCE_ENABLED=true/);
    assert.deepEqual(readFileSync(join(h.root, 'state/current-release.json')), state);
    assert.deepEqual(readFileSync(join(h.root, 'releases/history.tsv')), history);
    assert.equal(h.latestOperation().id, operations);
    assert.equal(h.running(), released);
    const calls = h.calls().slice(before).join('\n');
    assert.match(calls, / up --detach --wait .* --no-build --pull never --no-deps api/);
    assert.match(calls, / exec -T web nginx -s reload/);
    assert.doesNotMatch(calls, /docker build|migrate-cli|mariadb-dump|--remove-orphans/);

    writeFileSync(
      env,
      readFileSync(env, 'utf8').replace('PERSISTENCE_ENABLED=true', 'PERSISTENCE_ENABLED=false'),
    );
    const full = h.run('reconfigure', '--yes');
    assert.equal(full.status, 0, full.stderr);
    assert.match(
      readFileSync(join(h.fake, 'running-app-env'), 'utf8'),
      /PERSISTENCE_ENABLED=false/,
    );
    assert.equal(h.current()?.commit, released);
  });

  it('blocks before reconciliation for a missing image, invalid configuration or incomplete runtime', () => {
    const h = host();
    const release = develop(h);
    assert.equal(update(h).done, 'succeeded');
    for (const reason of ['invalid-compose', 'invalid-app']) {
      h.setFake('fail', reason);
      const before = h.calls().length;
      const result = h.run('reconfigure', '--yes');
      assert.equal(result.status, 1);
      assert.match(
        result.stderr,
        /invalid Compose configuration|API configuration validation failed/,
      );
      assert.doesNotMatch(result.stdout + result.stderr, new RegExp(DB_PASSWORD));
      assert.ok(
        !h
          .calls()
          .slice(before)
          .some((call) => call.includes(' up ')),
      );
    }
    h.setFake('fail', '');
    h.setFake('images', `emucat-web:${release}\n`);
    assert.match(h.run('reconfigure', '--yes').stderr, /required image/);
    writeFileSync(join(h.root, 'releases', release, 'browser-runtime.digest'), 'incomplete');
    assert.match(h.run('reconfigure', '--yes').stderr, /pin is missing/);
  });

  it('reports Compose, health and smoke failures without a release rollback and releases the lock', () => {
    const h = host();
    const release = develop(h);
    assert.equal(update(h).done, 'succeeded');
    for (const failure of ['up', 'unhealthy', 'smoke']) {
      h.setFake('fail', failure);
      const result = h.run('reconfigure', '--yes');
      assert.equal(result.status, 1);
      assert.match(result.stderr, /could not reconcile|is not healthy|API is not reachable/);
      assert.match(result.stderr, /No configuration rollback was attempted/);
      assert.doesNotMatch(result.stdout, /installed and healthy/);
      assert.equal(h.current()?.commit, release);
    }
    h.setFake('fail', '');
    assert.equal(h.run('reconfigure', '--yes').status, 0);
  });

  it('exits 75 without touching Compose when the common deployment lock is occupied', () => {
    const h = host();
    assert.equal(update(h).done, 'succeeded');
    const before = h.calls().length;
    const held = spawnSync(
      'flock',
      [join(h.root, 'state/deploy.lock'), 'bash', CTL, 'reconfigure', '--yes'],
      {
        env: h.env,
        encoding: 'utf8',
      },
    );
    assert.equal(held.status, 75, held.stderr);
    assert.match(held.stderr, /deployment lock is busy/);
    assert.equal(h.calls().length, before);
  });
});

function runtimeRelease(h: Host, release: string, protocol: 1 | 3 = 1, useReleasePin = false) {
  const cache = join(h.root, 'state/browser-runtimes');
  const installed = join(h.root, 'tooling/bin');
  const fixture = join(h.dir, release);
  for (const path of [cache, installed, fixture, join(h.work, 'deploy/nginx')]) {
    mkdirSync(path, { recursive: true });
  }
  for (const name of [
    'browser-runtime.compose.yaml',
    'browser-construction-runtime.compose.yaml',
    'nginx/browser-runtime.conf.template',
  ]) {
    copyFileSync(join(REPOSITORY, 'deploy', name), join(h.work, 'deploy', name));
  }
  const verifier = join(installed, 'browser-runtime.mjs');
  copyFileSync(join(REPOSITORY, 'deploy/bin/browser-runtime.mjs'), verifier);
  mkdirSync(join(installed, 'pcx86-abi3'), { recursive: true });
  for (const file of [
    'browser-runtime-abi3.mjs',
    'pcx86-abi3/manifest.schema.json',
    'pcx86-abi3/profile.schema.json',
  ]) {
    copyFileSync(join(REPOSITORY, 'deploy/bin', file), join(installed, file));
  }
  const appEnv = join(h.configDir, 'app.env');
  if (!readFileSync(appEnv, 'utf8').includes('BROWSER_RUNTIME_ORIGIN=')) {
    appendFileSync(
      appEnv,
      'PUBLIC_ORIGIN=https://app.example.invalid\nBROWSER_RUNTIME_ORIGIN=https://runtime.example.invalid\n',
    );
  }
  const files = [
    'LICENSE.txt',
    'NOTICE.txt',
    'pcx86.js',
    'runtime.css',
    'runtime.html',
    ...(protocol === 1 ? ['runtime.mjs'] : []),
  ];
  const artifacts = Object.fromEntries(
    files.map((name) => {
      const body = Buffer.from(`Synthetic ${release} ${name}\n`);
      writeFileSync(join(fixture, name), body);
      return [name, { size: body.length, sha256: sha256(body) }];
    }),
  );
  const identity = {
    engine: 'pcx86',
    sourceRepository: 'davidfriscia/pcjs',
    release,
    sourceCommit: '1'.repeat(40),
    bridgeProtocol: protocol,
    adapterCompatibility: protocol,
  };
  const previewManifest = JSON.parse(
    readFileSync(join(REPOSITORY, 'deploy/test/fixtures/pcx86-abi3/manifest.example.json'), 'utf8'),
  );
  const abi3Metadata = {
    engineBaseline: previewManifest.engineBaseline,
    constructionVersions: previewManifest.constructionVersions,
    profile: {
      id: previewManifest.constructionProfile.id,
      version: previewManifest.constructionProfile.version,
      sha256: previewManifest.constructionProfile.sha256,
    },
  };
  const manifest =
    protocol === 3
      ? {
          ...previewManifest,
          release,
          sourceCommit: identity.sourceCommit,
          buildMode: 'production',
          toolchain: { ...previewManifest.toolchain, platform: 'win32-x64' },
          artifacts,
        }
      : {
          ...identity,
          schemaVersion: 1,
          engineVersion: '2.30',
          profile: 'ibm-at-5170-rev3-cga',
          toolchain: { node: '22.22.3' },
          recipe: { id: 'synthetic-v1', sha256: sha256('recipe') },
          lockSha256: sha256('lock'),
          inputsSha256: sha256('input'),
          artifacts,
          qualification: { inherited: 'none', synthetic: 'deployment harness', guest: 'not used' },
          license: 'LICENSE.txt',
          notice: 'NOTICE.txt',
        };
  const serializedManifest = JSON.stringify(manifest);
  writeFileSync(join(fixture, 'manifest.json'), serializedManifest);
  const suppliedArchive = protocol === 3 ? process.env.EMUCAT_TEST_ABI3_ARCHIVE : undefined;
  const suppliedPin = protocol === 3 ? process.env.EMUCAT_TEST_ABI3_PIN : undefined;
  assert.equal(
    Boolean(suppliedArchive),
    Boolean(suppliedPin),
    'Provide the exact ABI 3 archive and pin together',
  );
  const archive = suppliedArchive
    ? readFileSync(suppliedArchive)
    : execFileSync('tar', [
        '--format=ustar',
        '--mode=644',
        '--mtime=@0',
        '--owner=0',
        '--group=0',
        '--numeric-owner',
        '-C',
        fixture,
        '-cf',
        '-',
        ...files,
        'manifest.json',
      ]);
  const digest = sha256(archive);
  const archivePath = join(fixture, `${release}.tar`);
  const pinPath =
    protocol === 3
      ? join(
          useReleasePin ? join(h.work, 'deploy') : h.configDir,
          'browser-construction-runtime-pin.json',
        )
      : join(h.work, 'deploy/browser-runtime-pin.json');
  writeFileSync(archivePath, archive);
  writeFileSync(
    pinPath,
    suppliedPin
      ? readFileSync(suppliedPin)
      : JSON.stringify({
          ...identity,
          asset: `${release}.tar`,
          archiveSize: archive.length,
          archiveSha256: digest,
          ...(protocol === 3
            ? { ...abi3Metadata, manifestSha256: sha256(serializedManifest) }
            : {}),
        }),
  );
  // Prime the actual validated cache without GitHub traffic; every emucatctl invocation still
  // executes the installed verifier and checks that the app's pin matches the immutable cache.
  execFileSync(process.execPath, [
    '--input-type=module',
    '--eval',
    `import {readFile} from 'node:fs/promises';
     const [verifier, pin, cache, archive] = process.argv.slice(1);
     const {acquire} = await import(verifier);
     await acquire(JSON.parse(await readFile(pin, 'utf8')), cache, false, () => readFile(archive));`,
    pathToFileURL(verifier).href,
    pinPath,
    cache,
    archivePath,
  ]);
  const commit = protocol === 1 ? h.commit('develop', release) : develop(h);
  return { commit, digest, cacheEntry: join(cache, digest) };
}

describe('update', () => {
  it('deploys the tip of the configured branch, never another branch', () => {
    const h = host();
    const target = develop(h);
    const { result, events, done } = update(h);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(done, 'succeeded');
    assert.equal(lastValue(events, 'target'), target);
    assert.equal(h.current()?.commit, target);
    assert.equal(h.running(), target);
    assert.ok(h.images().includes(`emucat-api:${target}`));
    assert.ok(h.images().includes(`emucat-web:${target}`));
    assert.ok(builds(h).some((call) => call.includes(`EMUCAT_COMMIT=${target}`)));
    // Stages in order, ending in completed.
    const stages = events.filter((event) => event.key === 'stage').map((event) => event.value);
    assert.deepEqual(stages, [
      'checking_repository',
      'fetching_source',
      'building',
      'testing',
      'backing_up_database',
      'applying_migrations',
      'starting_services',
      'health_checking',
      'completed',
    ]);

    // A commit on main is invisible to a develop host.
    h.commit('main', 'Production-only change');
    const check = h.run('check-update', '--json');
    assert.equal(check.status, 0, check.stderr);
    assert.equal(JSON.parse(check.stdout).updateAvailable, false);
    assert.equal(JSON.parse(check.stdout).remote.commit, target);
  });

  it('does nothing when the deployed release is current and healthy', () => {
    const h = host();
    assert.equal(update(h).done, 'succeeded');
    const before = builds(h).length;
    const second = update(h);
    assert.equal(second.result.status, 0);
    assert.equal(lastValue(second.events, 'outcome'), 'up_to_date');
    assert.equal(builds(h).length, before);
  });

  it('backs up before migrating and keeps the previous images', () => {
    const h = host();
    const first = develop(h);
    update(h);
    const second = h.commit('develop', 'Add a column', '0002_next');
    h.setFake('applied', '0001_initial_schema\n');
    h.setFake('migrations_applied', '1');
    const before = h.calls().length;
    const { result, events } = update(h);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(h.current(), { ...h.current(), commit: second, previous: first });
    const backup = lastValue(events, 'backup');
    assert.match(backup ?? '', /^emucat-db-\d{8}T\d{9}Z-[0-9a-f]{12}\.sql\.gz$/);
    const dump = gunzipSync(readFileSync(join(h.backups, backup as string))).toString();
    assert.match(dump, /-- Dump completed/);
    // Order within this update: back up, then migrate, then start.
    const calls = h.calls().slice(before);
    const dumpAt = calls.findIndex((c) => c.startsWith('mariadb-dump'));
    const migrateAt = calls.findIndex((c) => /compose .*run .*migrate-cli/.test(c));
    const upAt = calls.findIndex((c) => / up /.test(c));
    assert.ok(dumpAt >= 0 && dumpAt < migrateAt && migrateAt < upAt, calls.join('\n'));
    assert.ok(h.images().includes(`emucat-api:${first}`), 'previous images are kept for rollback');
    assert.equal(readdirSync(h.backups).filter((file) => file.endsWith('.partial')).length, 0);
  });

  it('refuses when the branch moved since the administrator checked it', () => {
    const h = host();
    const seen = develop(h);
    h.commit('develop', 'Pushed meanwhile');
    const { result, error } = update(h, '--expect', seen);
    assert.equal(result.status, 1);
    assert.equal(error, 'target_changed');
    assert.equal(builds(h).length, 0);
    assert.equal(h.current(), null);
  });

  it('accepts only a full commit as --expect', () => {
    const h = host();
    for (const value of ['main', 'HEAD', develop(h).slice(0, 12), '--force']) {
      const result = h.run('update', '--yes', '--expect', value);
      assert.equal(result.status, 1, value);
      assert.match(result.stderr, /full lowercase commit/);
    }
    assert.equal(builds(h).length, 0);
  });

  it('refuses to run while another update holds the lock', async () => {
    const h = host();
    const holder = spawn('flock', [join(h.root, 'state/deploy.lock'), 'sleep', '5']);
    await new Promise((resolve) => setTimeout(resolve, 300));
    try {
      const { result, error } = update(h);
      assert.equal(result.status, 75);
      assert.equal(error, 'update_in_progress');
      assert.equal(builds(h).length, 0);
    } finally {
      holder.kill();
    }
  });

  it('stops cleanly when the repository cannot be fetched', () => {
    const h = host();
    h.writeConfig({ EMUCAT_GIT_URL: join(h.dir, 'does-not-exist.git') });
    const { result, error, events } = update(h);
    assert.equal(result.status, 1);
    assert.equal(error, 'fetch_failed');
    assert.equal(lastValue(events, 'rollback'), 'not_needed');
    assert.equal(builds(h).length, 0);
  });

  it('does not build, back up, migrate or activate if the pinned runtime cannot be verified', () => {
    const h = host();
    assert.equal(update(h).done, 'succeeded');
    const running = h.running();
    const broken = runtimeRelease(h, 'broken-runtime');
    writeFileSync(join(broken.cacheEntry, 'static/runtime.html'), 'tampered cache entry');
    const before = h.calls().length;
    const { result, events, error } = update(h, '--expect', broken.commit);
    assert.equal(result.status, 1);
    assert.equal(error, 'runtime_acquisition_failed');
    assert.equal(lastValue(events, 'rollback'), 'not_needed');
    assert.ok(
      !h
        .calls()
        .slice(before)
        .some((c) => /^docker build|^mariadb-dump|compose .* (up|run) /.test(c)),
    );
    assert.equal(h.running(), running);
    assert.equal(h.current()?.commit, running);
  });

  it('activates and rolls back to the matching cached runtime without replacing the other bundle', () => {
    const h = host();
    const first = runtimeRelease(h, 'first-runtime');
    const firstUpdate = update(h, '--expect', first.commit);
    assert.equal(
      firstUpdate.result.status,
      0,
      firstUpdate.result.stderr + firstUpdate.result.stdout,
    );
    const mediaRoot = join(h.root, 'data/browser-media');
    for (const category of ['firmware', 'library', 'staging']) {
      mkdirSync(join(mediaRoot, category));
      writeFileSync(join(mediaRoot, category, 'fixture.bin'), `Synthetic ${category}\n`);
    }
    const next = runtimeRelease(h, 'next-runtime');
    h.setFake('applied', '0001_initial_schema\n');
    const secondUpdate = update(h, '--expect', next.commit);
    assert.equal(
      secondUpdate.result.status,
      0,
      secondUpdate.result.stderr + secondUpdate.result.stdout,
    );
    const backup = lastValue(secondUpdate.events, 'backup');
    assert.ok(backup && backup.endsWith('.sql.gz'));
    const mediaBackup = join(h.backups, backup.replace(/\.sql\.gz$/, '.browser-media.tar.gz'));
    const contents = execFileSync('tar', ['-tzf', mediaBackup], { encoding: 'utf8' });
    assert.deepEqual(contents.trim().split('\n').sort(), [
      'firmware/',
      'firmware/fixture.bin',
      'library/',
      'library/fixture.bin',
    ]);
    assert.equal(readFileSync(join(h.fake, 'running-runtime'), 'utf8').trim(), next.digest);
    const rollback = h.run('rollback-app', '--yes', '--to', first.commit);
    assert.equal(rollback.status, 0, rollback.stderr);
    assert.equal(h.running(), first.commit);
    assert.equal(readFileSync(join(h.fake, 'running-runtime'), 'utf8').trim(), first.digest);
    const recorded = JSON.parse(readFileSync(join(h.root, 'state/current-release.json'), 'utf8'));
    assert.equal(recorded.browserRuntimeSha256, first.digest);
    assert.ok(existsSync(join(next.cacheEntry, 'artifact.tar')));
  });

  it('activates the optional ABI 3 overlay independently and rolls back to the legacy-only release', () => {
    const h = host();
    const legacy = runtimeRelease(h, 'legacy-only');
    assert.equal(update(h, '--expect', legacy.commit).done, 'succeeded');
    const construction = runtimeRelease(h, 'pcx86-emucat-abi3-test', 3, true);
    const next = runtimeRelease(h, 'legacy-next');
    const env = join(h.configDir, 'app.env');
    appendFileSync(
      env,
      'BROWSER_CONSTRUCTION_RUNTIME_ORIGIN=https://construction.example.invalid\n',
    );
    const localPin = join(h.configDir, 'browser-construction-runtime-pin.json');
    writeFileSync(localPin, '{}');
    assert.equal(update(h, '--expect', next.commit).error, 'configuration_invalid');
    assert.equal(h.running(), legacy.commit);
    // An invalid explicit override must not fall back to the release pin.
    writeFileSync(
      localPin,
      readFileSync(join(h.work, 'deploy/browser-construction-runtime-pin.json')),
    );
    assert.equal(update(h, '--expect', next.commit).done, 'succeeded');
    const repoOnly = h.commit('develop', 'Use the committed ABI 3 pin');
    rmSync(localPin);
    const installed = update(h, '--expect', repoOnly);
    assert.equal(installed.result.status, 0, installed.result.stderr + installed.result.stdout);
    const release = join(h.root, 'releases', repoOnly);
    assert.match(
      readFileSync(join(release, 'browser-frame.conf'), 'utf8'),
      /frame-src https:\/\/runtime\.example\.invalid https:\/\/construction\.example\.invalid"/,
    );
    assert.match(
      readFileSync(join(release, 'browser-construction-runtime.env'), 'utf8'),
      new RegExp(`/${construction.digest}/runtime\\.html`),
    );
    assert.doesNotMatch(
      readFileSync(join(release, 'browser-construction-runtime.conf'), 'utf8'),
      /runtime\\\.mjs/,
    );
    assert.deepEqual(
      readFileSync(join(release, 'browser-construction-runtime.tar')),
      readFileSync(join(construction.cacheEntry, 'artifact.tar')),
    );
    assert.ok(h.calls().some((call) => call.includes('browser-construction-runtime.compose.yaml')));
    assert.equal(
      readFileSync(join(h.fake, 'running-construction-runtime'), 'utf8'),
      construction.digest,
    );
    const reconfigured = h.run('reconfigure', 'api', '--yes');
    assert.equal(reconfigured.status, 0, reconfigured.stderr);
    assert.equal(h.running(), repoOnly);
    assert.equal(
      readFileSync(join(h.fake, 'running-construction-runtime'), 'utf8'),
      construction.digest,
    );
    const pin = join(release, 'browser-construction-runtime-pin.json');
    const pinBytes = readFileSync(pin);
    rmSync(pin);
    const invalid = h.run('reconfigure', '--yes');
    assert.equal(invalid.status, 1);
    assert.match(invalid.stderr, /pin or digest does not match the recorded release/);
    writeFileSync(pin, pinBytes);
    h.setFake('applied', '0001_initial_schema\n');
    const rollback = h.run('rollback-app', '--yes', '--to', legacy.commit);
    assert.equal(rollback.status, 0, rollback.stderr);
    assert.equal(readFileSync(join(h.fake, 'running-runtime'), 'utf8'), legacy.digest);
    assert.equal(readFileSync(join(h.fake, 'running-construction-runtime'), 'utf8'), '');
  });

  it('imports library bytes only after a matched backup and keeps stdin out of command arguments', () => {
    const h = host();
    const release = runtimeRelease(h, 'library-runtime');
    const deployed = update(h, '--expect', release.commit);
    assert.equal(deployed.result.status, 0, deployed.result.stderr);
    const input = '{"version":1,"fixture":"synthetic"}';
    const runImport = (...args: string[]) =>
      spawnSync(CTL, ['import-browser-library', ...args], {
        env: h.env,
        encoding: 'utf8',
        input,
        timeout: 60_000,
      });
    h.setFake('fail', 'backup');
    const refused = runImport();
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /pre-import backup failed/);
    assert.equal(existsSync(join(h.fake, 'browser-library-stdin')), false);
    h.setFake('fail', null);
    const expected = 'd'.repeat(64);
    assert.notEqual(runImport('--expect', 'invalid').status, 0);
    const imported = runImport('--expect', expected);
    assert.equal(imported.status, 0, imported.stderr);
    assert.equal(readFileSync(join(h.fake, 'browser-library-stdin'), 'utf8'), input);
    assert.equal(
      h.calls().some((call) => call.includes(input)),
      false,
    );
    assert.ok(h.calls().some((call) => call.includes(`import --expect ${expected}`)));
    const dump = readdirSync(h.backups).find((name) => name.endsWith('-browser-library.sql.gz'));
    assert.ok(dump);
    assert.ok(existsSync(join(h.backups, dump.replace(/\.sql\.gz$/, '.browser-media.tar.gz'))));
  });

  it('requires a reviewed construction digest and paired backup before forwarding stdin', () => {
    const h = host();
    const release = runtimeRelease(h, 'construction-runtime');
    const deployed = update(h, '--expect', release.commit);
    assert.equal(deployed.result.status, 0, deployed.result.stderr);
    const input = '{"version":1,"fixture":"construction"}';
    const runImport = (...args: string[]) =>
      spawnSync(CTL, ['import-browser-construction', ...args], {
        env: h.env,
        encoding: 'utf8',
        input,
        timeout: 60_000,
      });
    const sha = 'a'.repeat(64);
    assert.notEqual(runImport().status, 0);
    h.setFake('fail', 'backup');
    assert.match(runImport('--expect', sha).stderr, /pre-import backup failed/);
    assert.equal(existsSync(join(h.fake, 'browser-construction-stdin')), false);
    h.setFake('fail', null);
    const imported = runImport('--expect', sha);
    assert.equal(imported.status, 0, imported.stderr);
    assert.equal(readFileSync(join(h.fake, 'browser-construction-stdin'), 'utf8'), input);
    const dump = readdirSync(h.backups).find((name) =>
      name.endsWith('-browser-construction.sql.gz'),
    );
    assert.ok(dump);
    assert.ok(existsSync(join(h.backups, dump.replace(/\.sql\.gz$/, '.browser-media.tar.gz'))));
  });

  it('exports only from a running release with census support and does not take a backup', () => {
    const h = host();
    const release = runtimeRelease(h, 'construction-export');
    const exportInventory = () => h.run('export-browser-construction');
    assert.match(exportInventory().stderr, /current application must be healthy/);
    const deployed = update(h, '--expect', release.commit);
    assert.equal(deployed.result.status, 0, deployed.result.stderr);
    const backups = readdirSync(h.backups);
    assert.notEqual(h.run('export-browser-construction', 'extra').status, 0);
    h.setFake('fail', 'browser-construction-export-unsupported');
    assert.match(exportInventory().stderr, /deployed API does not support/);
    h.setFake('fail', 'browser-construction-export');
    const failed = exportInventory();
    assert.notEqual(failed.status, 0);
    assert.match(failed.stderr, /discard the output/);
    h.setFake('fail', null);
    const exported = exportInventory();
    assert.equal(exported.status, 0, exported.stderr);
    assert.deepEqual(JSON.parse(exported.stdout), {
      version: 1,
      fixture: 'construction-inventory',
    });
    assert.deepEqual(readdirSync(h.backups), backups);
  });

  it('forwards qualification input only to the healthy release and preserves an uncertain exit', () => {
    const h = host();
    const release = runtimeRelease(h, 'construction-qualification');
    const password = 'synthetic-qualification-password';
    const input = `${password}\n{"fixture":"qualification-evidence"}`;
    const run = (...args: string[]) =>
      spawnSync(CTL, ['qualify-browser-construction', ...args], {
        env: h.env,
        encoding: 'utf8',
        input,
        timeout: 60_000,
      });
    assert.match(run('dry-run', 'fixture-admin').stderr, /current application must be healthy/);
    const deployed = update(h, '--expect', release.commit);
    assert.equal(deployed.result.status, 0, deployed.result.stderr);
    h.setFake('fail', 'browser-qualification-unsupported');
    assert.match(run('dry-run', 'fixture-admin').stderr, /deployed API does not support/);
    assert.equal(existsSync(join(h.fake, 'browser-qualification-stdin')), false);
    h.setFake('fail', null);
    const dryRun = run('dry-run', 'fixture-admin');
    assert.equal(dryRun.status, 0, dryRun.stderr);
    assert.deepEqual(JSON.parse(dryRun.stdout), { verified: true });
    assert.equal(readFileSync(join(h.fake, 'browser-qualification-stdin'), 'utf8'), input);
    h.setFake('fail', 'browser-qualification-unconfirmed');
    const result = run(
      'publish',
      'fixture-admin',
      '--approve',
      'a'.repeat(64),
      '--impact',
      'b'.repeat(64),
    );
    assert.equal(result.status, 3, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { error: { code: 'publication_unconfirmed' } });
    assert.ok(h.calls().every((call) => !call.includes(password)));
  });

  for (const [fail, code] of [
    ['build', 'build_failed'],
    ['verify', 'test_failed'],
  ] as const) {
    it(`stops before touching the database when ${fail} fails`, () => {
      const h = host();
      update(h);
      const running = h.running();
      h.commit('develop', 'Broken change');
      h.setFake('fail', fail);
      const { result, error, events } = update(h);
      assert.equal(result.status, 1);
      assert.equal(error, code);
      assert.equal(lastValue(events, 'rollback'), 'not_needed');
      assert.equal(h.running(), running);
      const after = h.calls().slice(h.calls().findLastIndex((c) => c.includes('--target runtime')));
      assert.ok(!after.some((c) => c.startsWith('mariadb-dump') || / up | run /.test(c)));
    });
  }

  it('stops before migrating when the backup fails, leaving no partial file', () => {
    const h = host();
    update(h);
    const running = h.running();
    h.commit('develop', 'Needs a backup');
    h.setFake('applied', '0001_initial_schema\n');
    h.setFake('fail', 'backup');
    const { result, error } = update(h);
    assert.equal(result.status, 1);
    assert.equal(error, 'backup_failed');
    assert.deepEqual(readdirSync(h.backups), ['manual-dump-before-install.sql.gz']);
    assert.ok(!h.calls().some((c) => /migrate-cli/.test(c) && c.includes(develop(h))));
    assert.equal(h.running(), running);
  });

  it('reports a failed migration as unsafe to roll back, and keeps the old containers', () => {
    const h = host();
    update(h);
    const running = h.running();
    h.commit('develop', 'Bad migration', '0002_bad');
    h.setFake('applied', '0001_initial_schema\n');
    h.setFake('fail', 'migrate');
    const { result, error, events } = update(h);
    assert.equal(result.status, 1);
    assert.equal(error, 'migration_failed');
    assert.equal(lastValue(events, 'rollback'), 'unsafe');
    assert.ok(lastValue(events, 'backup'));
    assert.equal(h.running(), running);
    assert.equal(h.current()?.commit, running);
  });

  it('restores the previous release when health checks fail and no migration ran', () => {
    const h = host();
    update(h);
    const previous = h.running();
    const next = h.commit('develop', 'Crashes at start');
    h.setFake('applied', '0001_initial_schema\n');
    h.setFake('unhealthy', next);
    const { result, error, events } = update(h);
    assert.equal(result.status, 1);
    assert.equal(error, 'health_check_failed');
    assert.equal(lastValue(events, 'rollback'), 'restored_previous');
    assert.equal(h.running(), previous);
    assert.equal(h.current()?.commit, previous, 'a failed release is never recorded');
  });

  it('does not restore the previous release over migrated data', () => {
    const h = host();
    update(h);
    const next = h.commit('develop', 'Migrates then crashes', '0002_next');
    h.setFake('applied', '0001_initial_schema\n');
    h.setFake('migrations_applied', '1');
    h.setFake('unhealthy', next);
    const { error, events } = update(h);
    assert.equal(error, 'health_check_failed');
    assert.equal(lastValue(events, 'rollback'), 'unsafe');
    assert.equal(h.running(), next);
  });

  it('recovers from an interrupted deployment', async () => {
    const h = host();
    update(h);
    const previous = h.current()?.commit;
    const next = h.commit('develop', 'Slow build');
    h.setFake('applied', '0001_initial_schema\n');
    h.setFake('build_sleep', '30');
    const earlier = new Set(h.operations());
    const child = spawn(CTL, ['update', '--yes'], { env: h.env, detached: true, stdio: 'ignore' });
    const deadline = Date.now() + 15_000;
    let id = '';
    while (Date.now() < deadline && !id) {
      for (const candidate of h.operations().filter((op) => !earlier.has(op))) {
        if (h.events(candidate).some((e) => e.key === 'stage' && e.value === 'building')) {
          id = candidate;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(id, 'the update reached the build');
    // A power cut, an OOM kill: no trap runs.
    process.kill(-(child.pid as number), 'SIGKILL');
    await new Promise((resolve) => setTimeout(resolve, 300));
    const events = h.events(id);
    assert.equal(lastValue(events, 'done'), undefined);
    const derived = deriveOperation(id, null, events, false);
    assert.equal(derived.status, 'failed');
    assert.equal(derived.error?.code, 'interrupted');
    assert.equal(h.current()?.commit, previous, 'the release record is unchanged');

    // The lock died with the process, and the next update completes.
    h.setFake('build_sleep', null);
    const retry = update(h);
    assert.equal(retry.result.status, 0, retry.result.stderr);
    assert.equal(h.current()?.commit, next);
  });

  it('keeps every backup by default, and prunes only with an explicit retention count', () => {
    const h = host();
    update(h);
    h.setFake('applied', '0001_initial_schema\n');
    for (let i = 0; i < 3; i++) assert.equal(h.run('backup').status, 0);
    assert.equal(readdirSync(h.backups).filter((file) => file.endsWith('.sql.gz')).length, 4);
    assert.equal(
      readdirSync(h.backups).filter((file) => file.endsWith('.browser-media.tar.gz')).length,
      3,
    );
    h.writeConfig({ EMUCAT_BACKUP_RETENTION_COUNT: '2' });
    assert.equal(h.run('backup').status, 0);
    const own = readdirSync(h.backups).filter((file) => file.startsWith('emucat-db-'));
    const dumps = own.filter((file) => file.endsWith('.sql.gz'));
    assert.equal(dumps.length, 2);
    assert.deepEqual(
      own.filter((file) => file.endsWith('.browser-media.tar.gz')).sort(),
      dumps.map((file) => file.replace(/\.sql\.gz$/, '.browser-media.tar.gz')).sort(),
    );
  });
});

describe('rollback-app', () => {
  it('refuses when the database has migrations the older release does not know', () => {
    const h = host();
    update(h);
    h.commit('develop', 'With migration', '0002_next');
    h.setFake('applied', '0001_initial_schema\n');
    update(h);
    h.setFake('applied', '0001_initial_schema\n0002_next\n');
    const result = h.run('rollback-app', '--yes');
    assert.equal(result.status, 3);
    assert.match(result.stderr, /unsafe/);
  });

  it('runs the previous release again when the schema allows it', () => {
    const h = host();
    update(h);
    const first = h.current()?.commit;
    h.commit('develop', 'No migration');
    h.setFake('applied', '0001_initial_schema\n');
    update(h);
    const result = h.run('rollback-app', '--yes');
    assert.equal(result.status, 0, result.stderr);
    assert.equal(h.running(), first);
    assert.equal(h.current()?.commit, first);
  });

  it('accepts only releases deployed on this host', () => {
    const h = host();
    update(h);
    h.setFake('applied', '0001_initial_schema\n');
    for (const value of ['main', 'f'.repeat(40)]) {
      const result = h.run('rollback-app', '--yes', '--to', value);
      assert.equal(result.status, 1, value);
    }
  });
});

describe('configuration', () => {
  it('rejects a branch that looks like an option or a ref expression', () => {
    const h = host();
    for (const branch of ['--upload-pack=x', 'develop~1', 'develop..main', '@{-1}']) {
      h.writeConfig({ EMUCAT_BRANCH: branch });
      const result = h.run('status');
      assert.equal(result.status, 1, branch);
    }
  });

  it('never evaluates configuration values', () => {
    const h = host();
    const marker = join(h.dir, 'pwned');
    h.writeConfig({ EMUCAT_ENVIRONMENT: `$(touch ${marker})` });
    assert.equal(h.run('status').status, 1);
    writeFileSync(
      join(h.configDir, 'app.env'),
      `DB_NAME=emucat-db\nDB_USER=emucat-usr\nDB_PASSWORD=$(touch ${marker})\n`,
    );
    h.writeConfig();
    h.run('backup');
    assert.equal(existsSync(marker), false);
  });

  it('refuses the MariaDB root account for the application', () => {
    const h = host();
    writeFileSync(join(h.configDir, 'app.env'), 'DB_NAME=emucat-db\nDB_USER=root\nDB_PASSWORD=x\n');
    const result = h.run('backup');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /root account/);
  });
});

describe('layout', () => {
  it('keeps releases, state, backups and every path given to Compose under EMUCAT_ROOT', () => {
    const h = host();
    const first = develop(h);
    assert.equal(update(h).done, 'succeeded');
    h.setFake('applied', '0001_initial_schema\n');
    assert.equal(h.run('backup').status, 0);
    const second = h.commit('develop', 'Second release');
    assert.equal(update(h).done, 'succeeded');
    const rollback = h.run('rollback-app', '--yes');
    assert.equal(rollback.status, 0, rollback.stderr);

    for (const commit of [first, second]) {
      assert.ok(existsSync(join(h.root, `releases/${commit}/compose.yaml`)));
      assert.ok(existsSync(join(h.root, `releases/${commit}/migrations.txt`)));
    }
    assert.ok(existsSync(join(h.root, 'releases/history.tsv')));
    assert.ok(existsSync(join(h.root, 'state/current-release.json')));
    // Build exports are temporary and removed after a successful update.
    assert.deepEqual(readdirSync(join(h.root, 'state/builds')), []);
    assert.ok(readdirSync(h.backups).some((file) => /^emucat-db-.*-manual\.sql\.gz$/.test(file)));

    // What Compose was given, for every update and the rollback.
    const environments = readFileSync(join(h.fake, 'compose-env'), 'utf8').trim().split('\n');
    assert.ok(environments.length >= 3);
    for (const line of environments) {
      assert.equal(
        line,
        [
          `EMUCAT_APP_ENV_FILE=${join(h.root, 'config/app.env')}`,
          `EMUCAT_DEPLOYER_TOKEN_FILE=${join(h.root, 'config/deployer.token')}`,
          `EMUCAT_MEDIA_DIR=${join(h.root, 'data/media')}`,
          `EMUCAT_NOTES_DIR=${join(h.root, 'data/notes')}`,
          `EMUCAT_SOCKET_DIR=${h.socketDir}`,
          `EMUCAT_TRANSFERS_DIR=${join(h.root, 'data/transfers')}`,
          `EMUCAT_REPOSITORY_SSH_DIR=${join(h.root, 'config/repository-ssh')}`,
          // No key was put in place, so the server is given none.
          'EMUCAT_REPOSITORY_SSH_KEY=',
        ].join(' '),
      );
    }
  });

  for (const line of [
    'EMUCAT_APP_ENV_FILE=/etc/emucat/app.env',
    'EMUCAT_DEPLOYER_TOKEN_FILE=/etc/emucat/deployer.token',
    'EMUCAT_MEDIA_DIR=/srv/emucat/media',
    'EMUCAT_BACKUP_DIR=/var/backups/emucat',
  ]) {
    it(`refuses the old path setting ${line}`, () => {
      const h = host();
      const [key, value] = line.split('=') as [string, string];
      h.writeConfig({ [key]: value });
      for (const command of ['status', 'backup', 'update']) {
        const result = h.run(command, '--yes');
        assert.equal(result.status, 1, command);
        assert.match(result.stderr, /no longer supported/);
      }
      assert.equal(builds(h).length, 0);
    });
  }

  it('refuses a configuration file that is not EMUCAT_ROOT/config/deploy.env', () => {
    const h = host();
    h.writeConfig({ EMUCAT_ROOT: join(h.dir, 'elsewhere') });
    const result = h.run('status');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /must be .*elsewhere\/config\/deploy\.env/);
  });

  it('refuses init and install without root', () => {
    const h = host();
    for (const command of ['init', 'install']) {
      const result = h.run(command);
      assert.equal(result.status, 1, command);
      assert.match(result.stderr, /must run as root/);
    }
  });
});

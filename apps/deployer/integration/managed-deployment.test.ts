import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { it } from 'node:test';
import { createHost } from './harness.ts';

function baseline(t: { after(fn: () => void): void }, production = false) {
  const h = createHost();
  t.after(h.cleanup);
  h.setFake('managed', '');
  appendFileSync(
    join(h.configDir, 'app.env'),
    '\nBROWSER_EMULATION_ENABLED=false\nBROWSER_SERVER_PERSISTENCE_ENABLED=false\n',
  );
  if (production) h.writeConfig({ EMUCAT_ENVIRONMENT: 'production', EMUCAT_BRANCH: 'main' });
  const branch = production ? 'main' : 'develop';
  h.commit(branch, 'Switch to the environment branch');
  mkdirSync(join(h.work, 'deploy/bin'));
  writeFileSync(
    join(h.work, 'deploy/bin/deployment.sh'),
    '# fixture for managed release detection\n',
  );
  const base = h.commit(branch, 'Managed application baseline');
  const result = h.run('update', '--yes', '--expect', base);
  assert.equal(result.status, 0, result.stderr);
  return { h, base, branch };
}

it('deploys an application-only release once, preserving disabled flags without a package or restore', (t) => {
  const { h, base, branch } = baseline(t);
  const next = h.commit(branch, 'An application-only change');
  const result = h.run('update', '--yes', '--expect', next);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /No publication required/);
  const { id } = h.latestOperation();
  const report: {
    from: string;
    runningCommit: string;
    featureFlags: string;
    overallStatus: string;
    checks: { status: string; reason: string }[];
  } = JSON.parse(readFileSync(join(h.root, `state/operations/${id}.report.json`), 'utf8'));
  assert.equal(report.from, base);
  assert.equal(report.runningCommit, next);
  assert.equal(report.featureFlags, 'false/false');
  assert.equal(report.overallStatus, 'completed');
  assert.ok(
    report.checks.some(
      ({ status, reason }) => status === 'SKIP' && reason.includes('Disposable restore'),
    ),
  );
  assert.equal(h.run('rollback-app', '--to', base, '--yes').status, 0);
});

it('reuses a matching checkpoint after failed activation and blocks unrelated maintenance', (t) => {
  const { h, base, branch } = baseline(t);
  const next = h.commit(branch, 'Deployment to resume');
  h.setFake('fail', 'up');
  const failure = h.run('update', '--yes', '--expect', next);
  assert.equal(failure.status, 1);
  assert.equal(h.current()?.commit, base);
  const { id } = h.latestOperation();
  assert.equal(readFileSync(join(h.root, 'state/deployment.pending'), 'utf8').trim(), id);
  assert.match(h.run('backup').stderr, /incomplete/);
  const previousDumpCount = h.calls().filter((call) => call.startsWith('mariadb-dump')).length;
  h.setFake('fail', null);
  const retry = h.run('update', '--yes', '--expect', next, '--resume', id);
  assert.equal(retry.status, 0, retry.stderr);
  assert.equal(
    h.calls().filter((call) => call.startsWith('mariadb-dump')).length,
    previousDumpCount,
  );
  assert.equal(h.current()?.commit, next);
});

it('requires a rehearsal for a production schema change before stopping services', (t) => {
  const { h, base, branch } = baseline(t, true);
  const next = h.commit(branch, 'Add a forward migration', '0002_next');
  const result = h.run('update', '--yes', '--expect', next);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Production schema\/storage migrations require/);
  assert.equal(h.running(), base);
  assert.ok(!h.calls().some((call) => call.includes('stop -t 75')));
});

it('takes a verified checkpoint without a disposable restore on a test schema update', (t) => {
  const { h, base, branch } = baseline(t);
  const next = h.commit(branch, 'Add a forward migration', '0002_next');
  const result = h.run('update', '--yes', '--expect', next);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Database schema: +0001_initial_schema -> 0002_next/);
  assert.match(result.stdout, /Checkpoint checksums and archive integrity/);
  assert.equal(h.current()?.commit, next);
  assert.equal(h.run('rollback-app', '--to', base, '--yes').status, 3);
});

it('rejects a package-bearing release from the ordinary browser update path before building', (t) => {
  const { h, base, branch } = baseline(t);
  writeFileSync(
    join(h.work, 'deploy/release-qualification.json'),
    JSON.stringify({
      version: 1,
      release: 'test-release',
      packageSha256: 'a'.repeat(64),
      revisionImpactSha256: 'b'.repeat(64),
      experimental: 1,
      validated: 0,
      additions: [],
    }),
  );
  const next = h.commit(branch, 'Needs a private package');
  const result = h.run(
    'update',
    '--expect',
    next,
    '--operation',
    '4aac3b16-ad56-4996-8219-2951349305dc',
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /browser updates cannot publish private packages/);
  assert.equal(h.running(), base);
  assert.ok(!h.calls().some((call) => call.includes(`emucat-api:${next}`)));
});

it('reports a web verification failure and verifies the still-running previous release', (t) => {
  const { h, base, branch } = baseline(t);
  const next = h.commit(branch, 'Web verification failure');
  h.setFake('fail', 'web-verify');
  const op = '68fc326b-2993-4e38-a2a4-030d82ccadc8';
  const directory = join(h.root, 'state/operations');
  const logPath = join(directory, `${op}.log`);
  // The deployment service normally owns this redirect; h.run captures the child output instead.
  writeFileSync(
    logPath,
    '#21 43.90 EMUCAT_WEB_VERIFY_RESULT ' +
      JSON.stringify({
        passed: 718,
        failed: 1,
        firstFailure: {
          file: 'test/archive-explorer.test.tsx',
          name: 'Archive Explorer > shows the image',
          error: 'Type error',
          message: 'sensitive assertion operand',
        },
      }) +
      '\n',
  );
  h.setFake('web-verify-output', readFileSync(logPath, 'utf8'));
  const result = h.run('update', '--expect', next, '--operation', op);
  assert.equal(result.status, 1);
  const raw = readFileSync(join(directory, `${op}.report.json`), 'utf8');
  const report = JSON.parse(raw);
  assert.equal(report.installedCommit, base);
  assert.equal(report.runningCommit, base);
  assert.equal(report.runningCommitStatus, 'verified');
  assert.equal(report.rollback, 'not_needed');
  assert.deepEqual(report.verificationFailure, {
    target: 'web:verify',
    passed: 718,
    failed: 1,
    logPath,
    firstFailure: {
      file: 'test/archive-explorer.test.tsx',
      name: 'Archive Explorer > shows the image',
      error: 'Type error',
    },
  });
  assert.ok(!raw.includes('sensitive assertion operand'));
  assert.ok(!h.calls().some((call) => call.startsWith('mariadb-dump')));
});

it('reports unknown running identity instead of guessing when API and web disagree', (t) => {
  const { h, branch } = baseline(t);
  const next = h.commit(branch, 'Build failure with a mixed running release');
  h.setFake('running-web', `${'f'.repeat(40)}\n`);
  h.setFake('fail', 'verify');
  assert.equal(h.run('update', '--yes', '--expect', next).status, 1);
  const { id } = h.latestOperation();
  const report = JSON.parse(
    readFileSync(join(h.root, `state/operations/${id}.report.json`), 'utf8'),
  );
  assert.equal(report.runningCommit, null);
  assert.equal(report.runningCommitStatus, 'unknown');
  assert.deepEqual(report.verificationFailure, { target: 'api:verify' });
});

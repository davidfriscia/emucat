import { canonicalPcx86Json } from '@emucat/contracts';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const digest = (char: string) => char.repeat(64);
const evidence = {
  format: 'emucat.pcx86.qualification-review',
  version: 1,
  archiveSha256: digest('a'),
  profileSha256: digest('b'),
  entries: [
    {
      profileId: `profile-${'c'.repeat(20)}`,
      revision: 1,
      tupleId: `config-${'d'.repeat(20)}`,
      definitionDigest: digest('e'),
      firmware: [
        {
          use: 'bios',
          assetId: `firmware-${'f'.repeat(32)}`,
          originalSha256: digest('1'),
          decodedSha256: digest('2'),
        },
      ],
      level: 'L3',
      result: 'passed',
      evidenceSha256: digest('3'),
      evidenceReference: 'disposable test',
      expectedReview: null,
      diskTemplateId: null,
    },
  ],
};
const text = canonicalPcx86Json(evidence);
const hash = createHash('sha256').update(text).digest('hex');
const entry = evidence.entries[0]!;
const scope = `${entry.profileId}/1/${entry.tupleId}`;

async function runScenario(scenario: 'lost-response' | 'already-published' | 'changed-impact') {
  let published = scenario === 'already-published';
  const calls: string[] = [];
  const api = createServer((req, res) => {
    req.resume();
    const route = req.url?.split('/').at(-1) ?? '';
    calls.push(route);
    res.setHeader('content-type', 'application/json');
    switch (route) {
      case 'login':
        res.setHeader('set-cookie', 'emucat_session=disposable; HttpOnly; Path=/');
        res.end(
          JSON.stringify({
            user: {
              id: 'd118a73f-b038-4ec2-93a1-86919d3dc35f',
              username: 'owner',
              displayName: 'Disposable owner',
              role: 'admin',
            },
            csrfToken: digest('0'),
            sessionId: '85041ec7-963b-4059-928c-d00b7b8455de',
            expiresAt: '2026-01-01T00:00:00.000Z',
          }),
        );
        return;
      case 'dry-run':
        res.end(
          JSON.stringify({
            packageSha256: hash,
            revisionImpactSha256: digest(scenario === 'changed-impact' ? '9' : '8'),
            entries: [
              {
                profileId: entry.profileId,
                revision: 1,
                tupleId: entry.tupleId,
                definitionDigest: entry.definitionDigest,
                evidenceSha256: entry.evidenceSha256,
                scope,
                family: 'COMPAQ',
                profileTitle: 'Disposable',
                title: 'Disposable',
                previousReview: published ? '1' : null,
                qualification: 'validated',
                revisionState: published ? 'published' : 'draft',
                action: published ? 'unchanged' : 'ready-for-approval',
              },
            ],
            conflicts: [],
            canPublish: !published,
            verified: published,
            revisions: [
              {
                profileId: entry.profileId,
                revision: 1,
                title: 'Disposable',
                family: 'COMPAQ',
                state: published ? 'published' : 'draft',
                action: published ? 'unchanged' : 'publish',
                approvedConfigurations: 1,
                otherConfigurations: 0,
              },
            ],
          }),
        );
        return;
      case 'publish':
        published = true;
        req.socket.destroy();
        return;
      case 'logout':
        res.writeHead(204).end();
        return;
      default:
        res.writeHead(404).end('{}');
    }
  });
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
  try {
    const address = api.address();
    if (!address || typeof address === 'string') throw new Error('Disposable API did not bind.');
    const child = spawn(
      process.execPath,
      [
        '--experimental-transform-types',
        fileURLToPath(new URL('../src/browser-workbench/qualification-cli.ts', import.meta.url)),
        'deploy',
        'owner',
        '--approve',
        hash,
        '--impact',
        digest('8'),
        scope,
      ],
      { env: { ...process.env, API_PORT: String(address.port) } },
    );
    child.stdin.end(`disposable-admin-password\n${text}`);
    let stdout = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      stdout += chunk;
    });
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('close', resolve);
      child.once('error', reject);
    });
    return { code, result: JSON.parse(stdout), calls };
  } finally {
    await new Promise<void>((resolve) => api.close(() => resolve()));
  }
}

describe('managed qualification publication', () => {
  it('verifies a committed publication after a lost response with the one original session', async () => {
    const { code, result, calls } = await runScenario('lost-response');
    expect(code).toBe(0);
    expect(result).toEqual({ verified: true, alreadyPublished: false, entries: 1 });
    expect(calls).toEqual(['login', 'dry-run', 'publish', 'dry-run', 'logout']);
  });

  it('does not republish an already verified package', async () => {
    const { code, result, calls } = await runScenario('already-published');
    expect(code).toBe(0);
    expect(result.alreadyPublished).toBe(true);
    expect(calls).toEqual(['login', 'dry-run', 'logout']);
  });

  it('refuses unexpected revision impact before a publication request', async () => {
    const { code, result, calls } = await runScenario('changed-impact');
    expect(code).toBe(2);
    expect(result.error.code).toBe('unexpected_deployment_impact');
    expect(calls).toEqual(['login', 'dry-run', 'logout']);
  });
});

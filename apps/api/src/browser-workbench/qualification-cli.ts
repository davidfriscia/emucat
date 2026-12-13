import {
  authenticatedSessionSchema,
  constructionQualificationBatchSchema,
  constructionQualificationReportSchema,
  CSRF_HEADER,
  loginRequestSchema,
  MAX_QUALIFICATION_PACKAGE_BYTES,
  pcx86Sha256,
} from '@emucat/contracts';
import { z } from 'zod';
import { createHash } from 'node:crypto';

const batchPath = '/admin/browser-library/hardware/construction-qualification/batch';
const responseError = z.object({ error: z.object({ code: z.string(), message: z.string() }) });
const additionsSchema = z
  .string()
  .regex(/^profile-[0-9a-f]{20}\/[1-9][0-9]*\/config-[0-9a-f]{20}$/)
  .array()
  .max(130);

type Report = z.infer<typeof constructionQualificationReportSchema>;
type Evidence = z.infer<typeof constructionQualificationBatchSchema>;

function checkDeploymentReview(
  report: Report,
  evidence: Evidence,
  digest: string,
  impact: string,
  additions: string[],
  mustBeVerified = false,
) {
  const scope = (item: Evidence['entries'][number] | Report['entries'][number]) =>
    `${item.profileId}/${item.revision}/${item.tupleId}`;
  const expected = new Map(evidence.entries.map((item) => [scope(item), item]));
  const draftScopes = new Set(additions);
  const draftRevisions = new Set(additions.map((id) => id.slice(0, id.lastIndexOf('/'))));
  const revisionKeys = new Set(
    evidence.entries.map(({ profileId, revision }) => `${profileId}/${revision}`),
  );
  if (
    report.packageSha256 !== digest ||
    report.revisionImpactSha256 !== impact ||
    report.conflicts.length ||
    report.entries.length !== expected.size ||
    new Set(report.entries.map(scope)).size !== expected.size ||
    report.revisions.length !== revisionKeys.size ||
    new Set(report.revisions.map(({ profileId, revision }) => `${profileId}/${revision}`)).size !==
      revisionKeys.size ||
    (mustBeVerified && !report.verified) ||
    report.verified === report.canPublish ||
    report.entries.some((entry) => {
      const item = expected.get(scope(entry));
      return (
        !item ||
        entry.definitionDigest !== item.definitionDigest ||
        entry.evidenceSha256 !== item.evidenceSha256 ||
        entry.qualification !== (item.level === 'L3' ? 'validated' : 'experimental') ||
        entry.revisionState !==
          (!report.verified && draftScopes.has(scope(entry)) ? 'draft' : 'published') ||
        entry.action !== (report.verified ? 'unchanged' : 'ready-for-approval')
      );
    }) ||
    report.revisions.some(({ profileId, revision, action, state }) => {
      const key = `${profileId}/${revision}`;
      const draft = !report.verified && draftRevisions.has(key);
      return (
        !revisionKeys.has(key) ||
        action !== (draft ? 'publish' : 'unchanged') ||
        state !== (draft ? 'draft' : 'published')
      );
    })
  )
    throw new CommandError(
      'unexpected_deployment_impact',
      'Qualification scopes, reviews or revision transitions differ from the approved release.',
      2,
    );
}

class CommandError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly exit: number,
  ) {
    super(message);
  }
}

async function post(origin: URL, path: string, headers: Record<string, string>, body?: unknown) {
  return fetch(new URL(`/api/v1${path}`, origin), {
    method: 'POST',
    headers: body === undefined ? headers : { ...headers, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(120_000),
    redirect: 'error',
  });
}

async function refused(response: Response, publishing: boolean): Promise<never> {
  const parsed = responseError.safeParse(await response.json());
  const exit =
    publishing && response.status >= 500 ? 3 : [400, 409, 422].includes(response.status) ? 2 : 1;
  throw new CommandError(
    parsed.success ? parsed.data.error.code : 'request_failed',
    parsed.success ? parsed.data.error.message : `API returned HTTP ${response.status}.`,
    exit,
  );
}

async function main() {
  const [mode, username, approveFlag, approveSha256, impactFlag, revisionImpactSha256] =
    process.argv.slice(2);
  const publishing = mode === 'publish';
  const deploying = mode === 'deploy';
  const additions = deploying
    ? additionsSchema.safeParse(process.argv.slice(8))
    : additionsSchema.safeParse([]);
  if (
    !username ||
    (mode === 'dry-run'
      ? process.argv.length !== 4
      : !(publishing || deploying) ||
        (publishing && process.argv.length !== 8) ||
        !additions.success ||
        approveFlag !== '--approve' ||
        impactFlag !== '--impact' ||
        !pcx86Sha256.safeParse(approveSha256).success ||
        !pcx86Sha256.safeParse(revisionImpactSha256).success)
  )
    throw new CommandError(
      'usage',
      'Use dry-run USER, publish USER --approve SHA256 --impact SHA256, or deploy with the same arguments and approved draft scopes.',
      1,
    );
  if (process.stdin.isTTY)
    throw new CommandError(
      'input_required',
      'Send the administrator password line followed by the JSON package on stdin.',
      1,
    );
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    if (!Buffer.isBuffer(chunk)) throw new Error('Expected binary stdin.');
    bytes += chunk.length;
    if (bytes > MAX_QUALIFICATION_PACKAGE_BYTES + 1024)
      throw new CommandError(
        'input_too_large',
        'The password line or qualification package exceeds the input limit.',
        1,
      );
    chunks.push(chunk);
  }
  const input = Buffer.concat(chunks, bytes);
  const newline = input.indexOf(10);
  if (newline < 1 || input.length - newline - 1 > MAX_QUALIFICATION_PACKAGE_BYTES)
    throw new CommandError(
      'invalid_input',
      'Expected a password line followed by a JSON package of at most 1 MiB.',
      1,
    );
  const login = loginRequestSchema.safeParse({
    username,
    password: input.subarray(0, newline).toString('utf8').replace(/\r$/, ''),
  });
  if (!login.success)
    throw new CommandError(
      'invalid_credentials',
      'Invalid administrator username or password input.',
      1,
    );
  const packageBytes = input.subarray(newline + 1);
  if (deploying && createHash('sha256').update(packageBytes).digest('hex') !== approveSha256)
    throw new CommandError(
      'invalid_package',
      'The qualification package does not match the release checksum.',
      2,
    );
  let candidate: unknown;
  try {
    candidate = JSON.parse(packageBytes.toString('utf8'));
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new CommandError('invalid_package', 'The qualification package is not valid JSON.', 2);
  }
  const evidence = constructionQualificationBatchSchema.safeParse(candidate);
  if (!evidence.success)
    throw new CommandError(
      'invalid_package',
      'The qualification package does not match the evidence format.',
      2,
    );

  const loopback = new URL(`http://127.0.0.1:${process.env.API_PORT ?? '4000'}`);
  const origin = process.env.PUBLIC_ORIGIN
    ? new URL(process.env.PUBLIC_ORIGIN).origin
    : loopback.origin;
  const response = await post(loopback, '/auth/login', { origin }, login.data);
  if (!response.ok) await refused(response, false);
  const session = authenticatedSessionSchema.parse(await response.json());
  const cookie = response.headers
    .getSetCookie()
    .map((value) => value.split(';', 1)[0])
    .find((value) => /^(?:__Host-)?emucat_session=/.test(value ?? ''));
  if (!cookie)
    throw new CommandError('session_missing', 'The API did not issue a session cookie.', 1);
  const headers = { origin, cookie, [CSRF_HEADER]: session.csrfToken };
  try {
    if (session.user.role !== 'admin')
      throw new CommandError('admin_required', 'An administrator account is required.', 1);
    if (deploying && additions.success) {
      const dryRun = async () => {
        const reply = await post(loopback, `${batchPath}/dry-run`, headers, evidence.data);
        if (!reply.ok) await refused(reply, false);
        return constructionQualificationReportSchema.parse(await reply.json());
      };
      const before = await dryRun();
      checkDeploymentReview(
        before,
        evidence.data,
        approveSha256!,
        revisionImpactSha256!,
        additions.data,
      );
      if (!before.verified) {
        try {
          const reply = await post(loopback, `${batchPath}/publish`, headers, {
            evidence: evidence.data,
            approveSha256,
            revisionImpactSha256,
          });
          if (!reply.ok) await refused(reply, true);
        } catch (error) {
          if (error instanceof CommandError && error.exit !== 3) throw error;
          // A lost response is not permission to publish again. The next request only verifies.
        }
        let after: Report;
        try {
          after = await dryRun();
        } catch {
          throw new CommandError(
            'publication_unconfirmed',
            'Publication could not be confirmed; resume with the same package.',
            3,
          );
        }
        checkDeploymentReview(
          after,
          evidence.data,
          approveSha256!,
          revisionImpactSha256!,
          additions.data,
          true,
        );
      }
      console.log(
        JSON.stringify({
          verified: true,
          alreadyPublished: before.verified,
          entries: before.entries.length,
        }),
      );
      return;
    }
    const result = await post(
      loopback,
      `${batchPath}/${mode}`,
      headers,
      publishing ? { evidence: evidence.data, approveSha256, revisionImpactSha256 } : evidence.data,
    );
    if (!result.ok) await refused(result, publishing);
    const report = constructionQualificationReportSchema.parse(await result.json());
    if (
      publishing &&
      (!report.verified ||
        report.packageSha256 !== approveSha256 ||
        report.revisionImpactSha256 !== revisionImpactSha256)
    )
      throw new CommandError(
        'publication_unconfirmed',
        'The API did not confirm the requested final state for the approved package and revisions.',
        3,
      );
    console.log(JSON.stringify(report));
    if (!report.canPublish && !report.verified) process.exitCode = 2;
  } catch (error) {
    if (error instanceof CommandError || !publishing) throw error;
    throw new CommandError(
      'publication_unconfirmed',
      'No verified response was received. Run a dry run with the same package before retrying.',
      3,
    );
  } finally {
    const loggedOut = await post(loopback, '/auth/logout', headers).then(
      (response) => response.ok,
      () => false,
    );
    if (!loggedOut)
      console.error(
        JSON.stringify({
          warning: 'The temporary session could not be revoked; inspect active sessions in EmuCat.',
        }),
      );
  }
}

try {
  await main();
} catch (error) {
  const failure =
    error instanceof CommandError
      ? error
      : new CommandError(
          'command_failed',
          'The command could not complete. Check the running API and local inputs.',
          1,
        );
  console.log(
    JSON.stringify({
      error: { code: failure.code, message: failure.message },
      ...(failure.exit === 3
        ? {
            recovery:
              'Run a dry run with the same package to verify the actual state before any retry.',
          }
        : {}),
    }),
  );
  process.exitCode = failure.exit;
}

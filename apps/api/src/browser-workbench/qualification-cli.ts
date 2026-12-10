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

const batchPath = '/admin/browser-library/hardware/construction-qualification/batch';
const responseError = z.object({ error: z.object({ code: z.string(), message: z.string() }) });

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
  if (
    !username ||
    (mode === 'dry-run'
      ? process.argv.length !== 4
      : !publishing ||
        process.argv.length !== 8 ||
        approveFlag !== '--approve' ||
        impactFlag !== '--impact' ||
        !pcx86Sha256.safeParse(approveSha256).success ||
        !pcx86Sha256.safeParse(revisionImpactSha256).success)
  )
    throw new CommandError(
      'usage',
      'Use dry-run USER or publish USER --approve SHA256 --impact SHA256.',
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
  let candidate: unknown;
  try {
    candidate = JSON.parse(input.subarray(newline + 1).toString('utf8'));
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

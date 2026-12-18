import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import console from 'node:console';
import process from 'node:process';
import {
  closeSync,
  constants,
  createReadStream,
  fstatSync,
  openSync,
  readSync,
  writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL, URL } from 'node:url';

const MiB = 1024 * 1024;
const catalogBundleLimit = 12 * MiB;
const integrationBundleLimit = 34 * MiB;
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const digest = (value) => /^[a-f0-9]{64}$/.test(value);
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const scope = ({ profileId, revision, tupleId }) => `${profileId}/${revision}/${tupleId}`;
const validScope = (value) =>
  /^profile-[a-f0-9]{20}\/[1-9][0-9]*\/config-[a-f0-9]{20}$/.test(value);
const requireCheck = (condition, message) => {
  if (!condition) throw new Error(message);
};
class PrivateInputError extends Error {}

function readBounded(path, limit = MiB) {
  // Open without blocking on a FIFO; reject links before trusting a caller-supplied path.
  const fd = openSync(
    path,
    constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0),
  );
  try {
    const stat = fstatSync(fd);
    requireCheck(stat.isFile() && stat.size > 0 && stat.size <= limit, 'Invalid file size or type');
    const buffer = Buffer.alloc(stat.size + 1);
    let bytes = 0;
    while (bytes < buffer.length) {
      const count = readSync(fd, buffer, bytes, buffer.length - bytes);
      if (count === 0) break;
      bytes += count;
    }
    if (bytes !== stat.size)
      throw new PrivateInputError('Private input file changed while being read');
    return buffer.subarray(0, bytes);
  } finally {
    closeSync(fd);
  }
}

async function readInput(limit = MiB) {
  // Owner forwarding may supply a nonblocking pipe. Let libuv wait for readable bytes.
  const buffer = Buffer.alloc(limit);
  let length = 0;
  for await (const chunk of process.stdin) {
    requireCheck(length + chunk.length <= limit, 'Private release package exceeds the input limit');
    chunk.copy(buffer, length);
    length += chunk.length;
  }
  if (!length) throw new PrivateInputError('Private input stream ended without a package');
  return buffer.subarray(0, length);
}

const json = (path, limit) => JSON.parse(readBounded(path, limit));

export function releaseDescriptor(value) {
  const {
    version,
    release,
    packageSha256,
    revisionImpactSha256,
    experimental,
    validated,
    additions,
    catalogImports,
    integrationBundle,
  } = value;
  requireCheck(
    Object.keys(value).length ===
      7 + Number(catalogImports !== undefined) + Number(integrationBundle !== undefined) &&
      version === 1 &&
      /^[A-Za-z0-9./-]{1,40}$/.test(release) &&
      digest(packageSha256) &&
      digest(revisionImpactSha256) &&
      [experimental, validated].every((n) => Number.isInteger(n) && n >= 0) &&
      experimental + validated > 0 &&
      experimental + validated <= 130 &&
      Array.isArray(additions) &&
      additions.length <= validated &&
      additions.every(validScope) &&
      new Set(additions).size === additions.length &&
      (integrationBundle === undefined ||
        (catalogImports === undefined &&
          object(integrationBundle) &&
          Object.keys(integrationBundle).length === 2 &&
          digest(integrationBundle.sha256) &&
          digest(integrationBundle.firmwareSha256))) &&
      (catalogImports === undefined ||
        (object(catalogImports) &&
          Object.keys(catalogImports).length === 4 &&
          digest(catalogImports.bundleSha256) &&
          digest(catalogImports.hardwareSha256) &&
          digest(catalogImports.constructionFileSha256) &&
          digest(catalogImports.constructionSha256) &&
          additions.length > 0)),
    'Invalid release qualification descriptor',
  );
  return value;
}

export function verifyIntegrationBundle(bytes, release, pin, firmwareApproval) {
  const approval = release.integrationBundle;
  requireCheck(
    approval &&
      firmwareApproval.target === 'MARS' &&
      firmwareApproval.sha256 === approval.firmwareSha256,
    'Private integration bundle does not match the approved MARS inputs',
  );
  requireCheck(
    bytes.length <= integrationBundleLimit,
    'Private integration bundle exceeds the input limit',
  );
  requireCheck(sha(bytes) === approval.sha256, 'Private integration bundle checksum mismatch');
  const parsed = JSON.parse(bytes);
  requireCheck(
    object(parsed) && Object.keys(parsed).length === 3 && parsed.version === 1,
    'Invalid private integration bundle',
  );
  const decode = (text, limit, digest) => {
    requireCheck(
      typeof text === 'string' && text.length <= Math.ceil(limit / 3) * 4,
      'Invalid private integration input size',
    );
    const data = Buffer.from(text, 'base64');
    requireCheck(
      data.length > 0 &&
        data.length <= limit &&
        data.toString('base64') === text &&
        sha(data) === digest,
      'Private integration input checksum mismatch',
    );
    return data;
  };
  const qualification = decode(parsed.qualification, MiB, release.packageSha256);
  const firmware = decode(parsed.firmware, 24 * MiB, approval.firmwareSha256);
  requireCheck(firmware.length === firmwareApproval.bytes, 'Private firmware size mismatch');
  verifyPackage(qualification, release, pin);
  return { qualification, firmware };
}

export function verifyCatalogBundle(bytes, release, pin) {
  const imports = release.catalogImports;
  requireCheck(
    imports && bytes.length <= catalogBundleLimit && sha(bytes) === imports.bundleSha256,
    'Private catalog bundle checksum mismatch',
  );
  const data = JSON.parse(bytes);
  requireCheck(
    object(data) && Object.keys(data).length === 4 && data.version === 1,
    'Invalid private catalog bundle',
  );
  const decode = (value, limit, checksum) => {
    requireCheck(
      typeof value === 'string' && value.length <= Math.ceil(limit / 3) * 4,
      'Invalid private catalog input size',
    );
    const bytes = Buffer.from(value, 'base64');
    requireCheck(
      bytes.length > 0 &&
        bytes.length <= limit &&
        bytes.toString('base64') === value &&
        sha(bytes) === checksum,
      'Private catalog input checksum mismatch',
    );
    return bytes;
  };
  const qualification = decode(data.qualification, MiB, release.packageSha256);
  const hardware = decode(data.hardware, 6 * MiB, imports.hardwareSha256);
  const construction = decode(data.construction, MiB, imports.constructionFileSha256);
  verifyPackage(qualification, release, pin);
  requireCheck(
    JSON.parse(construction).packageSha256 === imports.constructionSha256,
    'Unexpected construction receipt',
  );
  return { qualification, hardware, construction };
}

export function verifyPackage(bytes, release, pin) {
  requireCheck(sha(bytes) === release.packageSha256, 'Qualification package checksum mismatch');
  const p = JSON.parse(bytes);
  requireCheck(
    p.format === 'emucat.pcx86.qualification-review' &&
      p.version === 1 &&
      p.archiveSha256 === pin.archiveSha256 &&
      p.profileSha256 === pin.profile?.sha256 &&
      Array.isArray(p.entries) &&
      p.entries.length === release.experimental + release.validated &&
      p.entries.every(
        (item) =>
          validScope(scope(item)) &&
          digest(item.definitionDigest) &&
          digest(item.evidenceSha256) &&
          item.result === 'passed' &&
          Array.isArray(item.firmware),
      ) &&
      new Set(p.entries.map(scope)).size === p.entries.length &&
      p.entries.filter(({ level }) => level === 'L2').length === release.experimental &&
      p.entries.filter(({ level }) => level === 'L3').length === release.validated &&
      release.additions.every((id) => p.entries.some((e) => scope(e) === id && e.level === 'L3')),
    'Qualification package does not match the release, runtime pin or approved scopes',
  );
  return p;
}

export function verifyCatalog(snapshot, evidence, release, beforeImports = false) {
  requireCheck(
    snapshot.format === 'emucat.pcx86.catalog-snapshot' && snapshot.version === 1,
    'Invalid construction catalog census',
  );
  const members = new Map(snapshot.memberships.map((item) => [scope(item), item]));
  const additions = new Set(release.additions);
  for (const entry of evidence.entries) {
    const id = scope(entry);
    const item = members.get(id);
    if (
      beforeImports &&
      release.catalogImports &&
      additions.has(id) &&
      (!item || (item.state === 'draft' && item.attachedDigest === null))
    )
      continue;
    requireCheck(
      item?.attachedDigest === entry.definitionDigest &&
        (item.state === 'published' || (item.state === 'draft' && additions.has(id))),
      `Catalog membership does not match: ${id}`,
    );
    for (const asset of entry.firmware) {
      requireCheck(
        snapshot.firmware.some(
          (row) =>
            row.tupleId === entry.tupleId &&
            row.assetId === asset.assetId &&
            row.retired === 0 &&
            row.originalSha256 === asset.originalSha256 &&
            row.decodedSha256 === asset.decodedSha256,
        ),
        `Catalog firmware does not match: ${id}`,
      );
    }
    if (entry.diskTemplateId)
      requireCheck(
        snapshot.disks.some(
          (row) =>
            row.tupleId === entry.tupleId &&
            row.controllerIndex === 0 &&
            row.slot === 0 &&
            row.retired === 0 &&
            row.templateId === entry.diskTemplateId,
        ),
        `Catalog disk does not match: ${id}`,
      );
  }
}

function request(origin, route, { host, method = 'GET' } = {}) {
  const result = spawnSync(
    'curl',
    [
      '--disable',
      '--suppress-connect-headers',
      '--silent',
      '--show-error',
      '--max-time',
      '10',
      '--max-filesize',
      String(MiB),
      '--dump-header',
      '-',
      ...(host ? ['--header', `Host: ${host}`] : []),
      '--request',
      method,
      `${origin}${route}`,
    ],
    { maxBuffer: 2 * MiB },
  );
  requireCheck(result.status === 0, 'HTTP transport failed');
  const raw = result.stdout;
  const end = raw.indexOf('\r\n\r\n');
  requireCheck(end >= 0, 'Invalid HTTP response');
  const [status, ...headers] = raw.subarray(0, end).toString('latin1').split('\r\n');
  const values = (name) =>
    headers
      .filter((line) => line.toLowerCase().startsWith(`${name}:`))
      .map((line) => line.slice(name.length + 1).trim());
  return { status: Number(status.split(' ')[1]), values, body: raw.subarray(end + 4) };
}

const directive = (response, name) =>
  response
    .values('content-security-policy')
    .flatMap((value) => value.split(';').map((part) => part.trim().split(/\s+/)))
    .filter(([key]) => key === name)
    .map(([, ...tokens]) => tokens.sort().join(' '));

function probeApplication(origin, runtimeOrigins) {
  const ready = request(origin, '/api/v1/ready');
  const readiness = JSON.parse(ready.body);
  requireCheck(
    ready.status === 200 &&
      readiness.status === 'ready' &&
      readiness.checks?.database === 'ok' &&
      readiness.checks?.migrations === 'ok',
    'API/database not ready',
  );
  if (!runtimeOrigins.length) return;
  const page = request(origin, '/');
  const expected = [...runtimeOrigins].sort().join(' ');
  requireCheck(
    page.status === 200 &&
      directive(page, 'frame-src').includes(expected) &&
      directive(page, 'frame-src').every((value) => value === expected),
    'Unexpected app frame-src',
  );
}

function probeRuntime(ingress, origin, appOrigin, pin, manifestSha256) {
  const prefix = `/${pin.archiveSha256}`;
  const host = new URL(origin).hostname;
  for (const [path, status, method] of [
    [`${prefix}/runtime.html`, 200, 'GET'],
    [`${prefix}/manifest.json`, 200, 'GET'],
    [`${prefix}/unknown-asset`, 404, 'GET'],
    ['/api/v1/ready', 404, 'GET'],
    [`/${'0'.repeat(64)}/runtime.html`, 404, 'GET'],
    [`${prefix}/runtime.html`, 403, 'POST'],
  ]) {
    const reply = request(ingress, path, { host, method });
    requireCheck(
      method === 'POST' ? [403, 404, 405].includes(reply.status) : reply.status === status,
      `Unexpected HTTP status for ${method} ${path}`,
    );
    requireCheck(!reply.values('set-cookie').length, 'Runtime must not set cookies');
    if (status === 200) {
      requireCheck(
        directive(reply, 'frame-ancestors').length > 0 &&
          directive(reply, 'frame-ancestors').every((value) => value === appOrigin) &&
          directive(reply, 'default-src').includes("'none'") &&
          reply.values('x-content-type-options').includes('nosniff') &&
          reply.values('referrer-policy').includes('no-referrer') &&
          reply.values('cache-control').some((value) => /(?:^|,\s*)immutable(?:,|$)/i.test(value)),
        'Unexpected runtime frame-ancestors, CSP or cache policy',
      );
      if (path.endsWith('manifest.json'))
        requireCheck(
          sha(reply.body) === (pin.manifestSha256 ?? manifestSha256),
          'Served runtime manifest digest mismatch',
        );
    }
  }
}

function report(raw, state) {
  const fields = {};
  const checks = [];
  const errors = [];
  const warnings = [];
  for (const line of raw.trimEnd().split('\n')) {
    const [at, key, value, reason] = line.split('\t');
    if (key === 'check') checks.push({ at, status: value, reason });
    else if (key === 'error') errors.push({ at, code: value, reason });
    else if (key === 'warning') warnings.push({ at, code: value, reason });
    else if (key === 'verificationFailure') fields[key] = JSON.parse(value);
    else if (key !== 'pid') fields[key] = value;
  }
  if (fields.runningCommitStatus === 'unknown') fields.runningCommit = null;
  return {
    ...fields,
    overallStatus:
      fields.done === 'succeeded'
        ? 'completed'
        : fields.maintenance === 'true'
          ? fields.activationAttempted === 'true'
            ? 'application_update_incomplete'
            : 'recovery_required'
          : fields.done === 'failed'
            ? 'failed'
            : state || 'in_progress',
    ...(state ? { processStatus: state } : {}),
    checks,
    errors,
    warnings,
  };
}

function verificationFailure(component, log) {
  const result = { target: `${component}:verify`, ...(log ? { logPath: log } : {}) };
  if (component !== 'web' || !log) return result;
  // Consume only the structured reporter record, not human-readable Vitest or Docker diagnostics.
  const marker = /^(?:#\d+ \d+(?:\.\d+)? )?EMUCAT_WEB_VERIFY_RESULT (\{.{1,2000}\})$/gm;
  const output = readBounded(log, 32 * MiB).toString('utf8');
  for (const [, line] of output.matchAll(marker)) {
    let summary;
    try {
      summary = JSON.parse(line);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      continue;
    }
    if (
      !summary ||
      ![summary.passed, summary.failed].every((n) => Number.isSafeInteger(n) && n >= 0)
    )
      continue;
    const first = summary.firstFailure;
    return {
      ...result,
      passed: summary.passed,
      failed: summary.failed,
      ...(summary.failed > 0 &&
      /^test\/[A-Za-z0-9_/.-]+\.test\.tsx?$/.test(first?.file) &&
      typeof first?.name === 'string' &&
      first.name.length <= 240 &&
      [
        'Assertion failed',
        'Type error',
        'Reference error',
        'Range error',
        'Syntax error',
        'Test failed',
      ].includes(first.error)
        ? { firstFailure: { file: first.file, name: first.name, error: first.error } }
        : {}),
    };
  }
  return result;
}

async function verifyRestoredMedia(inventory, directory) {
  const lines = createInterface({ input: createReadStream(inventory) });
  let header = true;
  for await (const record of lines) {
    if (header) {
      header = false;
      continue;
    }
    const { path, sha256, size } = JSON.parse(record);
    requireCheck(
      /^persistent\/committed\/[a-f0-9-]{36}\.raw$/.test(path) &&
        digest(sha256) &&
        Number.isSafeInteger(size) &&
        size > 0,
      'Invalid checkpoint media inventory record',
    );
    const hash = createHash('sha256');
    let byteLength = 0;
    for await (const chunk of createReadStream(join(directory, path))) {
      byteLength += chunk.length;
      requireCheck(byteLength <= size, 'Restored checkpoint media exceeds the recorded size');
      hash.update(chunk);
    }
    requireCheck(
      byteLength === size && hash.digest('hex') === sha256,
      'Restored checkpoint media does not match its inventory',
    );
  }
  requireCheck(!header, 'Empty checkpoint media inventory');
}

async function main([command, ...args]) {
  switch (command) {
    case 'descriptor': {
      const d = releaseDescriptor(json(args[0]));
      console.log(
        [
          d.release,
          d.packageSha256,
          d.revisionImpactSha256,
          d.experimental,
          d.validated,
          ...d.additions,
        ].join('\n'),
      );
      break;
    }
    case 'package': {
      const bytes = args[1] === '-' ? await readInput() : readBounded(args[1]);
      verifyPackage(bytes, releaseDescriptor(json(args[0])), json(args[2]));
      await pipeline(Readable.from([bytes]), process.stdout);
      break;
    }
    case 'catalog-bundle': {
      const release = releaseDescriptor(json(args[0]));
      const bytes =
        args[1] === '-'
          ? await readInput(catalogBundleLimit)
          : readBounded(args[1], catalogBundleLimit);
      const files = verifyCatalogBundle(bytes, release, json(args[2]));
      for (const [name, content] of Object.entries(files))
        writeFileSync(join(args[3], `${name}.json`), content, { mode: 0o600, flag: 'wx' });
      break;
    }
    case 'catalog-imports': {
      const { catalogImports } = releaseDescriptor(json(args[0]));
      if (catalogImports)
        console.log([catalogImports.hardwareSha256, catalogImports.constructionSha256].join('\n'));
      break;
    }
    case 'integration-digest': {
      const { integrationBundle } = releaseDescriptor(json(args[0]));
      if (integrationBundle) console.log(integrationBundle.firmwareSha256);
      break;
    }
    case 'integration-bundle': {
      const release = releaseDescriptor(json(args[0]));
      const bytes =
        args[1] === '-'
          ? await readInput(integrationBundleLimit)
          : readBounded(args[1], integrationBundleLimit);
      const { qualification, firmware } = verifyIntegrationBundle(
        bytes,
        release,
        json(args[2]),
        json(args[3]),
      );
      writeFileSync(join(args[4], 'package.json'), qualification, { mode: 0o600, flag: 'wx' });
      writeFileSync(join(args[4], 'firmware.json'), firmware, { mode: 0o600, flag: 'wx' });
      break;
    }
    case 'input':
      await pipeline(Readable.from([readBounded(args[0], integrationBundleLimit)]), process.stdout);
      break;
    case 'firmware-bundle': {
      const approval = json(args[0]);
      const limit = 24 * MiB;
      requireCheck(
        approval.target === 'MARS' &&
          digest(approval.sha256) &&
          Number.isSafeInteger(approval.bytes) &&
          approval.bytes > 0 &&
          approval.bytes <= limit,
        'Invalid firmware library approval',
      );
      const bytes = args[1] === '-' ? await readInput(limit) : readBounded(args[1], limit);
      requireCheck(
        bytes.length === approval.bytes &&
          createHash('sha256').update(bytes).digest('hex') === approval.sha256,
        'Private firmware bundle does not match the reviewed bytes',
      );
      writeFileSync(args[2], bytes, { mode: 0o600, flag: 'wx' });
      console.log(approval.sha256);
      break;
    }
    case 'catalog': {
      const d = releaseDescriptor(json(args[0]));
      verifyCatalog(
        json(args[3], 16 * MiB),
        verifyPackage(readBounded(args[1]), d, json(args[2])),
        d,
        args[4] === 'before-imports',
      );
      break;
    }
    case 'probe-app':
      probeApplication(args[0], args.slice(1).filter(Boolean));
      break;
    case 'probe-runtime':
      probeRuntime(args[0], args[1], args[2], json(args[3]), args[4]);
      break;
    case 'report':
      console.log(JSON.stringify(report(readBounded(args[0]).toString(), args[1]), null, 2));
      break;
    case 'verification-failure':
      console.log(JSON.stringify(verificationFailure(args[0], args[1])));
      break;
    case 'restore-media':
      await verifyRestoredMedia(args[0], args[1]);
      break;
    default:
      throw new Error('Unknown deployment helper command');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    const systemError =
      typeof error?.code === 'string' &&
      (typeof error.syscall === 'string' || error.code === 'ERR_STREAM_PREMATURE_CLOSE');
    if (error instanceof PrivateInputError || systemError) {
      // Avoid printing filesystem paths or package data in the deployment event stream.
      console.error(
        `Deployment I/O failed: ${
          systemError ? `${error.syscall ?? 'stream'} (${error.code})` : error.message
        }`,
      );
      process.exitCode = 2;
    } else {
      console.error(
        `Deployment verification failed: ${error instanceof SyntaxError ? 'invalid JSON' : error.message}`,
      );
      process.exitCode = 1;
    }
  }
}

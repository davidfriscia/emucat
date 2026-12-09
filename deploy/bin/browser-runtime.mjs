/* global AbortSignal, fetch */
import { Buffer } from 'node:buffer';
import console from 'node:console';
import { createHash } from 'node:crypto';
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import { abi3ManifestIdentity, abi3PinIdentity } from './browser-runtime-abi3.mjs';

const repository = 'davidfriscia/pcjs';
const tuple = {
  engine: 'pcx86',
  engineVersion: '2.30',
  bridgeProtocol: 1,
  adapterCompatibility: 1,
  profile: 'ibm-at-5170-rev3-cga',
};
const dynamicTuple = {
  engine: tuple.engine,
  engineVersion: tuple.engineVersion,
  bridgeProtocol: 2,
  adapterCompatibility: 2,
  profiles: ['ibm-pc-5150-cga', 'ibm-xt-5160-cga', 'ibm-at-5170-rev3-cga'],
};
const abi3Files = [
  'LICENSE.txt',
  'NOTICE.txt',
  'manifest.json',
  'pcx86.js',
  'runtime.css',
  'runtime.html',
];
const legacyFiles = [...abi3Files, 'runtime.mjs'];
const runtimeFiles = (protocol) => (protocol === 3 ? abi3Files : legacyFiles);
const maxArchiveBytes = 8 * 1024 * 1024;
const maxManifestBytes = 32 * 1024;
const block = 512;
const sha = /^[a-f0-9]{64}$/;
const git = /^[a-f0-9]{40}$/;
const tag = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/;
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const text = (value) => typeof value === 'string' && /^[^\p{Cc}]{1,512}$/u.test(value);
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const exactKeys = (value, keys) =>
  object(value) &&
  Object.keys(value).length === keys.length &&
  keys.every((key) => Object.hasOwn(value, key));

function check(ok, message) {
  if (!ok) throw new Error(message);
}

async function readBounded(path, limit) {
  check((await lstat(path)).isFile(), 'Expected a regular runtime file');
  const handle = await open(path, 'r');
  try {
    const size = (await handle.stat()).size;
    check(size > 0 && size <= limit, 'Runtime file is outside its size limit');
    const bytes = Buffer.alloc(size + 1);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    check(bytesRead === size, 'Runtime file changed during verification');
    return bytes.subarray(0, size);
  } finally {
    await handle.close();
  }
}

function checkedPin(pin, preview) {
  const abi3 = pin?.bridgeProtocol === 3;
  check(
    exactKeys(pin, [
      'engine',
      'sourceRepository',
      'release',
      'asset',
      'archiveSize',
      'archiveSha256',
      'sourceCommit',
      'bridgeProtocol',
      'adapterCompatibility',
      ...(abi3 ? ['engineBaseline', 'constructionVersions', 'profile', 'manifestSha256'] : []),
    ]) &&
      pin.engine === tuple.engine &&
      pin.sourceRepository === repository &&
      typeof pin.release === 'string' &&
      tag.test(pin.release) &&
      pin.release.toLowerCase() !== 'latest' &&
      pin.asset === `${pin.release}.tar` &&
      Number.isSafeInteger(pin.archiveSize) &&
      pin.archiveSize > 0 &&
      pin.archiveSize <= maxArchiveBytes &&
      typeof pin.archiveSha256 === 'string' &&
      sha.test(pin.archiveSha256) &&
      typeof pin.sourceCommit === 'string' &&
      git.test(pin.sourceCommit) &&
      (abi3
        ? abi3PinIdentity(pin, preview)
        : !preview &&
          ((pin.bridgeProtocol === 1 && pin.adapterCompatibility === 1) ||
            (pin.bridgeProtocol === 2 && pin.adapterCompatibility === 2))),
    'Invalid or unsupported browser runtime pin',
  );
  return pin;
}

export function validatePin(pin) {
  return checkedPin(pin, false);
}

function field(header, offset, length) {
  const bytes = header.subarray(offset, offset + length);
  const end = bytes.indexOf(0);
  check(end < 0 || bytes.subarray(end).every((byte) => byte === 0), 'Invalid USTAR field');
  return bytes.subarray(0, end < 0 ? length : end).toString('latin1');
}

function octal(header, offset, length) {
  const digits = header.subarray(offset, offset + length).toString('latin1');
  check(/^ *[0-7]+[\0 ]*$/.test(digits), 'Invalid USTAR number');
  return Number.parseInt(digits, 8);
}

export function verifyBundle(archive, pin) {
  return verifyPinnedArchive(archive, pin, false);
}

export function verifyPreviewBundle(archive, pin) {
  return verifyPinnedArchive(archive, pin, true);
}

function verifyPinnedArchive(archive, pin, preview) {
  checkedPin(pin, preview);
  const files = runtimeFiles(pin.bridgeProtocol);
  check(
    archive.length === pin.archiveSize && hash(archive) === pin.archiveSha256,
    'Runtime archive size or SHA-256 mismatch',
  );
  const entries = new Map();
  let offset = 0;
  while (offset + block <= archive.length) {
    const header = archive.subarray(offset, offset + block);
    if (header.every((byte) => byte === 0)) break;
    const name = field(header, 0, 100);
    const type = header[156];
    check(
      files.includes(name) &&
        !entries.has(name) &&
        (type === 0 || type === 48) &&
        header.subarray(257, 265).equals(Buffer.from('ustar\0' + '00')) &&
        header.subarray(157, 257).every((byte) => byte === 0) &&
        header.subarray(345).every((byte) => byte === 0) &&
        octal(header, 100, 8) === 0o644 &&
        octal(header, 108, 8) === 0 &&
        octal(header, 116, 8) === 0 &&
        octal(header, 136, 12) === 0,
      'Unexpected, duplicate or non-regular runtime archive entry',
    );
    const expected = header.reduce((sum, byte, i) => sum + (i >= 148 && i < 156 ? 32 : byte), 0);
    check(octal(header, 148, 8) === expected, 'Invalid USTAR checksum');
    const size = octal(header, 124, 12);
    const start = offset + block;
    offset = start + Math.ceil(size / block) * block;
    check(
      size > 0 &&
        offset <= archive.length &&
        archive.subarray(start + size, offset).every((byte) => byte === 0),
      'Invalid runtime archive entry size or padding',
    );
    entries.set(name, archive.subarray(start, start + size));
  }
  check(
    entries.size === files.length &&
      archive.length % block === 0 &&
      archive.length - offset >= 2 * block &&
      archive.subarray(offset).every((byte) => byte === 0),
    'Incomplete runtime archive or unexpected trailer',
  );
  const manifestBytes = entries.get('manifest.json');
  check(manifestBytes.length <= maxManifestBytes, 'Runtime manifest is too large');
  const manifest = JSON.parse(manifestBytes.toString('utf8'));
  const artifactNames = files.filter((file) => file !== 'manifest.json');
  if (pin.bridgeProtocol === 3) {
    check(
      hash(manifestBytes) === pin.manifestSha256 && abi3ManifestIdentity(manifest, pin, preview),
      'Invalid or incompatible browser runtime ABI 3 manifest or construction profile',
    );
  } else {
    const expected = { 1: tuple, 2: dynamicTuple }[pin.bridgeProtocol];
    verifyLegacyManifest(manifest, pin, expected, artifactNames);
  }
  for (const filename of artifactNames) {
    const artifact = manifest.artifacts[filename];
    const bytes = entries.get(filename);
    check(
      exactKeys(artifact, ['size', 'sha256']) &&
        artifact.size === bytes.length &&
        artifact.sha256 === hash(bytes),
      `Runtime artifact failed verification: ${filename}`,
    );
  }
  return entries;
}

function verifyLegacyManifest(manifest, pin, expected, artifactNames) {
  check(
    exactKeys(manifest, [
      'schemaVersion',
      ...Object.keys(expected),
      'release',
      'sourceRepository',
      'sourceCommit',
      'toolchain',
      'recipe',
      'lockSha256',
      'inputsSha256',
      'artifacts',
      'qualification',
      'license',
      'notice',
    ]) &&
      manifest.schemaVersion === pin.bridgeProtocol &&
      Object.entries(expected).every(([key, value]) =>
        Array.isArray(value)
          ? Array.isArray(manifest[key]) &&
            manifest[key].length === value.length &&
            value.every((entry) => manifest[key].includes(entry))
          : manifest[key] === value,
      ) &&
      manifest.release === pin.release &&
      manifest.sourceRepository === pin.sourceRepository &&
      manifest.sourceCommit === pin.sourceCommit &&
      exactKeys(manifest.recipe, ['id', 'sha256']) &&
      text(manifest.recipe.id) &&
      typeof manifest.recipe.sha256 === 'string' &&
      sha.test(manifest.recipe.sha256) &&
      object(manifest.toolchain) &&
      Object.keys(manifest.toolchain).length > 0 &&
      Object.values(manifest.toolchain).every(text) &&
      typeof manifest.lockSha256 === 'string' &&
      sha.test(manifest.lockSha256) &&
      typeof manifest.inputsSha256 === 'string' &&
      sha.test(manifest.inputsSha256) &&
      exactKeys(manifest.qualification, ['inherited', 'synthetic', 'guest']) &&
      Object.values(manifest.qualification).every(text) &&
      manifest.license === 'LICENSE.txt' &&
      manifest.notice === 'NOTICE.txt' &&
      exactKeys(manifest.artifacts, artifactNames),
    'Invalid or incompatible browser runtime manifest',
  );
}

async function download(pin) {
  const signal = AbortSignal.timeout(120_000);
  let url = new URL(
    `https://github.com/${repository}/releases/download/${pin.release}/${pin.asset}`,
  );
  for (let redirects = 0; redirects <= 3; redirects++) {
    const response = await fetch(url, { redirect: 'manual', signal });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel();
      const next = response.headers.get('location');
      check(next, 'GitHub runtime download redirect has no destination');
      url = new URL(next, url);
      check(
        [
          'https://github.com',
          'https://release-assets.githubusercontent.com',
          'https://objects.githubusercontent.com',
        ].includes(url.origin) &&
          !url.username &&
          !url.password,
        'Unexpected runtime download destination',
      );
      continue;
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Error(`GitHub runtime download failed (HTTP ${response.status})`);
    }
    const result = Buffer.alloc(pin.archiveSize);
    let bytesRead = 0;
    for await (const chunk of response.body) {
      check(bytesRead + chunk.length <= result.length, 'Runtime download exceeds pinned size');
      result.set(chunk, bytesRead);
      bytesRead += chunk.length;
    }
    check(bytesRead === result.length, 'Runtime download is incomplete');
    return result;
  }
  throw new Error('Too many runtime download redirects');
}

export async function acquire(pin, cache, offline = false, fetchArchive = download) {
  validatePin(pin);
  const destination = join(cache, pin.archiveSha256);
  let existing;
  try {
    existing = await lstat(destination);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (existing) {
    check(existing.isDirectory(), 'Runtime cache entry is not a directory');
    const entries = verifyBundle(
      await readBounded(join(destination, 'artifact.tar'), pin.archiveSize),
      pin,
    );
    const publicRoot = join(destination, 'static');
    check((await lstat(publicRoot)).isDirectory(), 'Runtime static cache is not a directory');
    check(
      (await readdir(publicRoot)).length === entries.size,
      'Unexpected file in runtime static cache',
    );
    for (const [name, bytes] of entries) {
      check(
        (await readBounded(join(publicRoot, name), bytes.length)).equals(bytes),
        `Runtime cache mismatch: ${name}`,
      );
    }
    return;
  }
  check(!offline, 'Verified runtime cache entry is missing; rollback does not acquire artifacts');
  const archive = await fetchArchive(pin);
  const entries = verifyBundle(archive, pin);
  const staging = await mkdtemp(join(cache, '.runtime-'));
  try {
    await writeFile(join(staging, 'artifact.tar'), archive, { flag: 'wx', mode: 0o640 });
    const publicRoot = join(staging, 'static');
    await mkdir(publicRoot, { mode: 0o755 });
    for (const [name, bytes] of entries) {
      await writeFile(join(publicRoot, name), bytes, { flag: 'wx', mode: 0o644 });
    }
    // The directory is mounted into unprivileged nginx, independently of the deployer's umask.
    await chmod(publicRoot, 0o755);
    for (const name of entries.keys()) await chmod(join(publicRoot, name), 0o644);
    await rename(staging, destination);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [mode, pinPath, cache] = process.argv.slice(2);
  try {
    check(
      (mode === 'acquire' || mode === 'verify') && pinPath && cache,
      'Expected acquire|verify PIN CACHE',
    );
    const pin = validatePin(JSON.parse(await readBounded(pinPath, maxManifestBytes)));
    await acquire(pin, cache, mode === 'verify');
    console.log(pin.archiveSha256);
  } catch (error) {
    // Fetch exceptions can carry a signed redirect or remote URL; never print them.
    console.error(
      error instanceof SyntaxError
        ? 'Invalid runtime JSON'
        : error instanceof TypeError || error.name === 'TimeoutError'
          ? 'Runtime network request failed or timed out'
          : error.code
            ? `Runtime filesystem operation failed (${error.code})`
            : error.message,
    );
    process.exitCode = 1;
  }
}

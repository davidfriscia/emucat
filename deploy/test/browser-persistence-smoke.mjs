// Run in the final API container after its disposable administrator is provisioned.
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, open, readdir, statfs, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import process from 'node:process';
import { Readable } from 'node:stream';
import Fastify from 'fastify';
import { PersistentMediaStore } from './dist/browser-workbench/persistent-media.js';
import { loadConfig } from './dist/config.js';
import { createPool } from './dist/db/pool.js';

const config = loadConfig();
const pool = createPool(config.database);
const api = Fastify();
try {
  const [[user]] = await pool.query("SELECT id FROM users WHERE username = 'admin'");
  const store = new PersistentMediaStore(pool, config.browserMediaPath, api.log);
  const bytes = Buffer.alloc(368_640);
  bytes.write('disposable Linux persistence marker', 8192);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const media = {
    kind: 'personal-floppy',
    id: randomUUID(),
    label: 'Smoke',
    chs: [40, 2, 9, 512],
    provenance: { kind: 'blank' },
  };
  const key = { kind: media.kind, id: media.id };
  const signal = globalThis.AbortSignal.timeout(15_000);
  const receipt = await store.save(
    user.id,
    key,
    { media, sha256, expected: null, attempt: randomUUID() },
    Readable.from([bytes]),
    bytes.length,
    signal,
  );
  assert.equal((await store.discover(user.id, key, undefined, signal)).value.sha256, sha256);
  const [manifest, saved] = execFileSync(
    process.execPath,
    ['dist/browser-workbench/persistent-media-cli.js', 'verify', '--quiesced'],
    { encoding: 'utf8', timeout: 15_000 },
  )
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.equal(manifest.release, process.env.EMUCAT_BUILD_COMMIT);
  assert.ok(manifest.schema.includes('0032_browser_server_media'));
  assert.equal(saved.revision, receipt.revision);
  assert.equal(saved.sha256, sha256);

  // Docker's private /dev/shm tmpfs bounds this experiment independently of host storage.
  const scratch = await mkdtemp('/dev/shm/emucat-persistence-');
  const small = new PersistentMediaStore(pool, scratch, api.log);
  const temporary = { ...media, id: randomUUID() };
  const temporaryKey = { kind: temporary.kind, id: temporary.id };
  const publish = (save, image) =>
    small.bounded(user.id, () =>
      small.save(user.id, temporaryKey, save, Readable.from([image]), image.length, signal),
    );
  const initial = await publish(
    { media: temporary, sha256, expected: null, attempt: randomUUID() },
    bytes,
  );
  const updated = Buffer.from(bytes);
  updated.write('ENOSPC recovery', 8192);
  const next = {
    media: temporary,
    sha256: createHash('sha256').update(updated).digest('hex'),
    expected: initial.revision,
    attempt: randomUUID(),
  };
  const filler = join(scratch, 'filler');
  try {
    const { bsize, bavail } = await statfs(scratch);
    assert.ok(bsize * bavail <= 64 * 1024 * 1024, 'Expected Docker private tmpfs, at most 64 MiB');
    const block = Buffer.alloc(64 * 1024, 1);
    const file = await open(filler, 'wx');
    try {
      let remaining = bsize * bavail - block.length;
      assert.ok(remaining > updated.length);
      while (remaining > 0) {
        const length = Math.min(block.length, remaining);
        const { bytesWritten } = await file.write(block, 0, length);
        assert.ok(bytesWritten > 0);
        remaining -= bytesWritten;
      }
    } finally {
      await file.close();
    }
    await assert.rejects(publish(next, updated), {
      statusCode: 507,
      code: 'persistent_media_no_space',
    });
    assert.equal(
      (await small.discover(user.id, temporaryKey, undefined, signal)).value.revision,
      initial.revision,
    );
    assert.deepEqual(await readdir(small.staging), []);
    assert.deepEqual(await small.receipt(user.id, next), { state: 'unresolved' });
  } finally {
    await unlink(filler);
  }
  const retried = await publish(next, updated);
  assert.equal(retried.sha256, next.sha256);
  assert.notEqual(retried.revision, initial.revision);
  assert.equal(
    (await small.discover(user.id, temporaryKey, undefined, signal)).value.revision,
    retried.revision,
  );
  await small.changePersonal(user.id, temporary.id, retried.revision);
} finally {
  await api.close();
  await pool.end();
}

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import mysql from 'mysql2/promise';
import { nvramDigestInput, PCX86_NVRAM_CODEC } from '@emucat/contracts';
import { migrate } from '../dist/db/migrate.js';
import { BrowserNvramStore } from '../dist/browser-workbench/browser-nvram.js';

const [container, output] = process.argv.slice(2);
assert.equal(
  process.argv.length,
  4,
  'Usage: node b5c1-check-nvram-sql-recovery.mjs CONTAINER NEW_OUTPUT',
);
assert.match(container, /^emucat-b5c1-scratch-[a-z0-9-]+$/);
function docker(args, options) {
  return execFileSync('docker', args, { maxBuffer: 8 * 1024 * 1024, ...options });
}
const label = docker([
  'inspect',
  '--format',
  '{{index .Config.Labels "emucat.b5c1.disposable"}}',
  container,
]);
assert.equal(label.toString().trim(), 'true', 'The disposable MariaDB label is required');
const endpoint = docker(['port', container, '3306/tcp']).toString().trim();
assert.match(endpoint, /^127\.0\.0\.1:[0-9]+$/);
const password = process.env.MARIADB_ROOT_PASSWORD;
assert(password, 'Set MARIADB_ROOT_PASSWORD for the disposable container only');
const options = { host: '127.0.0.1', port: Number(endpoint.split(':')[1]), user: 'root', password };
const id = randomBytes(6).toString('hex');
const sourceName = `emucat_nvram_before_${id}`;
const recoveryName = `emucat_nvram_after_${id}`;
const created = [];
const admin = await mysql.createConnection(options);
let source;
let restored;
try {
  for (const name of [sourceName, recoveryName]) {
    await admin.query(`CREATE DATABASE ${name}`);
    created.push(name);
  }
  await migrate({ ...options, database: sourceName });
  source = mysql.createPool({ ...options, database: sourceName });
  restored = mysql.createPool({ ...options, database: recoveryName });
  const owner = randomUUID();
  await source.execute(
    'INSERT INTO users (id, username, display_name, role, password_hash) VALUES (?, ?, ?, ?, ?)',
    [owner, 'scratch', 'Scratch', 'user', 'not-used'],
  );
  await source.execute(
    "INSERT INTO virtual_machines (emulator_type, vm_name, execution_model) VALUES ('pcjs', 'Scratch', 'browser')",
  );
  const vmId = randomUUID();
  await source.execute(
    "INSERT INTO browser_vms (emulator_type, vm_name, owner_user_id, storage_id) VALUES ('pcjs', 'Scratch', ?, ?)",
    [owner, vmId],
  );
  const binding = {
    codec: PCX86_NVRAM_CODEC,
    definitionDigest: 'b9dab88ea3768d788dbac6feaa95b29f1610291742b0fc7e8fdcab99cdb46b2f',
    biosSha256: '834ce0ae3865e1be69c81eaedf32e7d663b4927c29dcea38748659bf15da4d43',
  };
  const target = { ...binding, vmId };
  const record = { ...binding, value: 1, sha256: '' };
  record.sha256 = createHash('sha256').update(nvramDigestInput(target, record)).digest('hex');
  const attempt = { target, attempt: randomUUID(), expected: null, record };
  const receipt = await new BrowserNvramStore(source).save(owner, target, attempt);
  const args = ['exec', '-i', '-e', 'MYSQL_PWD', container];
  const env = { ...process.env, MYSQL_PWD: password };
  const dump = docker(
    [
      ...args,
      'mariadb-dump',
      '-uroot',
      '--single-transaction',
      '--quick',
      '--routines',
      '--triggers',
      '--events',
      '--hex-blob',
      '--default-character-set=utf8mb4',
      sourceName,
    ],
    { env },
  );
  docker([...args, 'mariadb', '-uroot', recoveryName], { env, input: dump });
  const recovered = new BrowserNvramStore(restored);
  assert.deepEqual(await recovered.save(owner, target, attempt), receipt);
  const current = await recovered.current(owner, target);
  assert.deepEqual(current, { target, revision: receipt.revision, record });
  writeFileSync(output, JSON.stringify(current.record), { flag: 'wx', mode: 0o600 });
  console.log(
    'Disposable MariaDB logical dump/restore retained the verified NVRAM record and idempotent receipt.',
  );
} finally {
  await source?.end();
  await restored?.end();
  for (const name of created) await admin.query(`DROP DATABASE ${name}`);
  await admin.end();
}

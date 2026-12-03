/**
 * Combined load against the production API image (M3 §36 left this open; M4): the image as built for MARS, run as
 * `deploy/compose.yaml` runs it (read-only root, `init`, no new privileges, every capability dropped, UID/GID
 * 1000:1000, `/tmp` a 64 MiB tmpfs, 512 PIDs, **1 GiB of memory**), its configuration as `emucatctl` writes it. Only
 * the surroundings are the test's: a test database on the development MariaDB, the real SSH/SFTP test server of the
 * other suites as the repository, and this process as the browser. Nothing is mocked inside the container; the
 * probe (`tools/container-probe.mjs`, loaded with `NODE_OPTIONS`) only measures.
 *
 * Two phases of rounds, each followed by an idle wait longer than the disk sessions' idle time (60 s), so that every
 * session closes and opens again. Each round runs together:
 *
 * - legacy Deflate: preparations of three large images (2 build at once, 1 queued), then indexed random reads;
 * - seekable Deflate (decision 0065): two large FAT images and an NTFS one (the NTFS worker through the index);
 * - stored FAT, GPT and NTFS images (both NTFS workers), and small Deflated images inflated in memory;
 * - image previews at the pixel limit, text and hex previews, guest previews and downloads;
 * - catalog and administration traffic;
 * - VMDK disks (M5) of each supported profile: stored, small Deflated, seekable, legacy-indexed, and the members of
 *   an OVA read in place; FAT and NTFS;
 * - cancelled requests (downloads and listings abandoned after a few milliseconds);
 * - a readiness probe every 250 ms throughout, for responsiveness.
 *
 * Optional real agent archives of `486-dos622ita` join the rounds: `EMUCAT_CONTAINER_REAL_SEEKABLE` (an M4 agent's)
 * and `EMUCAT_CONTAINER_REAL_LEGACY` (an earlier agent's). They are copied into the test repository, never changed.
 * Real VirtualBox OVAs can join too, served in place: `EMUCAT_CONTAINER_REAL_OVA="<ova>::<VMDK member>;…"`.
 * `EMUCAT_CONTAINER_STRESS_MINUTES=<n>` keeps the first phase's rounds going for at least n minutes.
 *
 * Runs only with `EMUCAT_CONTAINER_STRESS=1`, Docker and MariaDB (`pnpm db:up`); minutes. `EMUCAT_CONTAINER_IMAGE`
 * (default `emucat-api:m4-final`), `EMUCAT_CONTAINER_STRESS_OUT=<file>` for the measurements as JSON. It removes its
 * container, database user and directories; it never touches another container.
 *
 * Where the container finds its database and repository (M5.1, native Linux). By default, as on Docker Desktop, both
 * are on the host and reached as `host.docker.internal`. On native Linux a container on a bridge network cannot reach
 * the host's loopback, so an isolated acceptance environment names them (docs/runbook-m5-1-native-linux-acceptance.md):
 * - `EMUCAT_CONTAINER_NETWORK=<name>`: the Docker network the API container joins (default: Docker's default bridge);
 * - `EMUCAT_CONTAINER_DB_HOST` / `EMUCAT_CONTAINER_DB_PORT`: the database as the container reaches it (default
 *   `host.docker.internal` and `DB_PORT`), for example a disposable MariaDB container on that network;
 * - `EMUCAT_CONTAINER_SFTP_HOST`: the test repository's address as the container reaches it (default
 *   `host.docker.internal`); with `EMUCAT_TEST_SFTP_HOST`, the single address the test SFTP server listens on (for
 *   example that network's gateway address, never every interface).
 * Before any load, a preflight from the API container itself checks the database (readiness) and the repository (the
 * server's own connection test: TCP, SSH host key against known_hosts, key authentication, remote root) and stops
 * the run if either fails.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  read as readFd,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gunzipSync } from 'node:zlib';
import sharp from 'sharp';
import { afterAll, describe, expect, it } from 'vitest';
import { ADMIN_PASSWORD, insertVm } from './browser-app.js';
import { closeServers, serverWorld, type ServerWorld } from './server-world.js';
import { closeWorlds } from './version-world.js';
import { vmdkFixture } from './vmdk-fixture.js';
import { buildTar, buildZip, manifestFor, seekableDeflate } from './zip-builder.js';

const enabled = process.env.EMUCAT_CONTAINER_STRESS === '1';
const NETWORK = process.env.EMUCAT_CONTAINER_NETWORK || null;
const DB_HOST_IN_CONTAINER = process.env.EMUCAT_CONTAINER_DB_HOST || 'host.docker.internal';
const DB_PORT_IN_CONTAINER = process.env.EMUCAT_CONTAINER_DB_PORT || process.env.DB_PORT || '3307';
const SFTP_HOST_IN_CONTAINER = process.env.EMUCAT_CONTAINER_SFTP_HOST || 'host.docker.internal';
const IMAGE = process.env.EMUCAT_CONTAINER_IMAGE ?? 'emucat-api:m4-final';
const ROUNDS = [3, 2];
/** Optional: the first phase's rounds go on, without a pause, for at least this many minutes (M5 ran 15). */
const SUSTAIN_MS = Number(process.env.EMUCAT_CONTAINER_STRESS_MINUTES ?? 0) * 60_000;
const IDLE_WAIT_MS = 70_000;
const LIMIT_BYTES = 1024 ** 3;
const MiB = 1024 * 1024;
const README_SHA256 = 'f72ca0d9f06b522ae3d18f9b7c17e1dd87c6d268f2bbac8f982afaaf8ae7ef09';
const image = (name: string) =>
  gunzipSync(readFileSync(new URL(`./fixtures/disk/${name}.gz`, import.meta.url)));
const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const docker = (...args: string[]) =>
  execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const readAsync = promisify(readFd);
const realFiles: number[] = [];
afterAll(async () => {
  await closeWorlds();
  await closeServers();
  for (const fd of realFiles.splice(0)) closeSync(fd);
});

const vmdk = (raw: string, name: string, profile: 'footer' | 'front' | 'sparse') =>
  vmdkFixture(image(raw), name, profile);

/**
 * A VMDK larger than the 16 MiB in-memory limit, also once compressed: the public FAT16 disk followed by deterministic
 * incompressible bytes (AES-CTR of zeros). A VMDK omits zero grains, so a mostly zero disk would stay small.
 */
function largeVmdk(name: string, noiseBytes: number, seed: number): Buffer {
  const cipher = createCipheriv('aes-128-ctr', Buffer.alloc(16, seed), Buffer.alloc(16));
  const noise = Buffer.concat([cipher.update(Buffer.alloc(noiseBytes)), cipher.final()]);
  return vmdkFixture(Buffer.concat([image('fat16-mbr.img'), noise]), name, 'sparse');
}

/** A disk-like image: a real MBR/FAT16 disk followed by low-entropy data, so that it compresses about 4:1. */
function largeDisk(totalBytes: number, seed: number): Buffer {
  const head = image('fat16-mbr.img');
  const data = Buffer.alloc(totalBytes);
  head.copy(data, 0);
  let x = seed;
  for (let i = head.length; i < totalBytes; i += 1) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    data[i] = x & 3;
  }
  return data;
}

async function bigPng(): Promise<Buffer> {
  const side = 4096;
  const raw = Buffer.alloc(side * side * 3);
  for (let y = 0; y < side; y += 1) {
    for (let x = 0; x < side; x += 1) {
      const at = (y * side + x) * 3;
      raw[at] = x & 255;
      raw[at + 1] = y & 255;
      raw[at + 2] = (x ^ y) & 255;
    }
  }
  return sharp(raw, { raw: { width: side, height: side, channels: 3 } })
    .png()
    .toBuffer();
}

/** Every file under a root, with its size: what the API could have written there. */
function tree(root: string): string[] {
  return readdirSync(root, { recursive: true })
    .map(String)
    .sort()
    .map((name) => {
      const info = statSync(join(root, name));
      return `${name} ${info.isDirectory() ? 'dir' : info.size}`;
    });
}

const percentile = (values: number[], p: number) => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] as number;
};
const round2 = (n: number | null) => (n === null ? null : Math.round(n * 100) / 100);

interface Disk {
  /** The request path's prefix (`…/versions/<id>/archive`). */
  base: string;
  path: string;
  /** How it must open. */
  source:
    | 'zip-deflated-seekable'
    | 'zip-deflated-index'
    | 'zip-stored'
    | 'zip-deflated-memory'
    | 'tar-member';
  kind:
    | 'legacy'
    | 'seekable'
    | 'seekable-ntfs'
    | 'stored'
    | 'stored-ntfs'
    | 'memory'
    | 'real'
    | 'vmdk'
    | 'vmdk-ntfs'
    | 'vmdk-legacy'
    | 'vmdk-real';
  /** `physical` for the members of an OVA (M5), `logical` otherwise. */
  view?: 'logical' | 'physical';
  /** A guest file whose SHA-256 is known, to catch silent corruption. */
  check?: { partition: string; file: string; sha256: string };
}

describe.skipIf(!enabled)('combined load in the production API container (1 GiB)', () => {
  it(
    'stays within the container limit, stays responsive, and serves, refuses or releases every request',
    { timeout: 3_600_000 },
    async () => {
      const w: ServerWorld = await serverWorld();
      const work = mkdtempSync(join(tmpdir(), 'emucat-container-stress-'));
      const name = `emucat-stress-${randomBytes(4).toString('hex')}`;
      const dbUser = `stress_${randomBytes(4).toString('hex')}`;
      const dbPassword = randomBytes(18).toString('hex');
      let started = false;
      try {
        // ---- The repository, as the container reaches it, and the versions in it.
        const repositoryUpdate = await w.admin.request({
          method: 'PUT',
          url: `/admin/repositories/${w.repository.id}`,
          payload: {
            name: 'NAS',
            host: 'nas.example',
            port: 22,
            username: w.sftp.username,
            remoteRoot: w.sftp.remoteRoot,
            serverHost: SFTP_HOST_IN_CONTAINER,
            serverPort: w.sftp.port,
          },
        });
        expect(repositoryUpdate.statusCode, repositoryUpdate.body).toBe(200);

        await insertVm(w.context.pool, { emulatorType: '86box', vmName: 'Stress' });
        const png = await bigPng();
        const files: Record<string, Buffer> = {
          'big-a': largeDisk(160 * MiB, 0x1234567),
          'big-b': largeDisk(160 * MiB, 0x7654321),
          'big-c': largeDisk(96 * MiB, 0x2468ace),
          'seek-a': largeDisk(160 * MiB, 0x1357913),
          'seek-b': largeDisk(160 * MiB, 0x3579135),
          'seek-ntfs': image('ntfs-mbr.img'),
          'hdd-stored.img': image('fat16-mbr.img'),
          'gpt-stored.img': image('fat32-gpt.img'),
          'ntfs-stored.img': image('ntfs-mbr.img'),
          'ntfs-stored.qcow2': image('ntfs.qcow2'),
          'floppy.img': image('floppy.img'),
          'small.qcow2': image('fat16-v3-4k.qcow2'),
          'one.png': png,
          'two.png': png,
          'notes.txt': Buffer.from('x'.repeat(200_000)),
          // M5: VMDK disks of each supported profile, stored, small Deflated, seekable and legacy-indexed.
          'vmdk-footer-stored.vmdk': vmdk('fat16-mbr.img', 'vmdk-footer-stored.vmdk', 'footer'),
          'vmdk-front-stored.vmdk': vmdk('fat16-mbr.img', 'vmdk-front-stored.vmdk', 'front'),
          'vmdk-sparse-stored.vmdk': vmdk('fat16-mbr.img', 'vmdk-sparse-stored.vmdk', 'sparse'),
          'vmdk-ntfs-stored.vmdk': vmdk('ntfs-mbr.img', 'vmdk-ntfs-stored.vmdk', 'footer'),
          'vmdk-front-small.vmdk': vmdk('fat16-mbr.img', 'vmdk-front-small.vmdk', 'front'),
          'seek-vmdk.vmdk': largeVmdk('seek-vmdk.vmdk', 24 * MiB, 5),
          'big-vmdk.vmdk': largeVmdk('big-vmdk.vmdk', 20 * MiB, 11),
        };
        const { entries } = manifestFor('86box', 'Stress', files);
        for (const entry of entries) if (entry.name.includes('-stored')) entry.stored = true;
        for (const entry of entries) {
          if (!entry.name.startsWith('seek-')) continue;
          const seekable = await seekableDeflate(entry.data as Buffer, 22, 1);
          entry.deflated = seekable.body;
          entry.centralExtra = seekable.extra;
        }
        const zip = buildZip(entries);
        const { id } = await w.insertVersion(zip, {
          vm: { emulatorType: '86box', vmName: 'Stress' },
        });
        const base = `/admin/vms/86box/Stress/versions/${id}/archive`;
        for (const key of Object.keys(files)) delete files[key];
        const fat = { partition: 'p1', file: 'README.TXT', sha256: README_SHA256 };
        const disks: Disk[] = [
          ...['big-a', 'big-b', 'big-c'].map((path): Disk => ({
            base,
            path,
            source: 'zip-deflated-index',
            kind: 'legacy',
            check: fat,
          })),
          ...['seek-a', 'seek-b'].map((path): Disk => ({
            base,
            path,
            source: 'zip-deflated-seekable',
            kind: 'seekable',
            check: fat,
          })),
          {
            base,
            path: 'seek-ntfs',
            source: 'zip-deflated-seekable',
            kind: 'seekable-ntfs',
            check: fat,
          },
          { base, path: 'hdd-stored.img', source: 'zip-stored', kind: 'stored', check: fat },
          { base, path: 'gpt-stored.img', source: 'zip-stored', kind: 'stored' },
          { base, path: 'ntfs-stored.img', source: 'zip-stored', kind: 'stored-ntfs', check: fat },
          { base, path: 'ntfs-stored.qcow2', source: 'zip-stored', kind: 'stored-ntfs' },
          { base, path: 'floppy.img', source: 'zip-deflated-memory', kind: 'memory' },
          { base, path: 'small.qcow2', source: 'zip-deflated-memory', kind: 'memory' },
          // M5: VMDK through each archive access path.
          ...(['footer', 'front', 'sparse'] as const).map((profile): Disk => ({
            base,
            path: `vmdk-${profile}-stored.vmdk`,
            source: 'zip-stored',
            kind: 'vmdk',
            check: fat,
          })),
          {
            base,
            path: 'vmdk-ntfs-stored.vmdk',
            source: 'zip-stored',
            kind: 'vmdk-ntfs',
            check: fat,
          },
          {
            base,
            path: 'vmdk-front-small.vmdk',
            source: 'zip-deflated-memory',
            kind: 'vmdk',
            check: fat,
          },
          {
            base,
            path: 'seek-vmdk.vmdk',
            source: 'zip-deflated-seekable',
            kind: 'vmdk',
            check: fat,
          },
          {
            base,
            path: 'big-vmdk.vmdk',
            source: 'zip-deflated-index',
            kind: 'vmdk-legacy',
            check: fat,
          },
        ];
        // M5: an OVA as VirtualBox exports it, its VMDK members read in place (physical view).
        await insertVm(w.context.pool, { emulatorType: 'virtualbox', vmName: 'StressOva' });
        const ova = await w.insertVersion(
          buildTar([
            ['stress.ovf', Buffer.from('<?xml version="1.0"?>\n<Envelope/>\n')],
            ['stress-disk001.vmdk', vmdk('fat16-mbr.img', 'stress-disk001.vmdk', 'footer')],
            ['stress-disk002.vmdk', vmdk('ntfs-mbr.img', 'stress-disk002.vmdk', 'footer')],
          ]),
          { vm: { emulatorType: 'virtualbox', vmName: 'StressOva' } },
        );
        const ovaBase = `/admin/vms/virtualbox/StressOva/versions/${ova.id}/archive`;
        disks.push(
          {
            base: ovaBase,
            path: 'stress-disk001.vmdk',
            source: 'tar-member',
            kind: 'vmdk',
            view: 'physical',
            check: fat,
          },
          {
            base: ovaBase,
            path: 'stress-disk002.vmdk',
            source: 'tar-member',
            kind: 'vmdk-ntfs',
            view: 'physical',
            check: fat,
          },
        );
        // Optional real VirtualBox OVAs (M5), served in place, never copied or changed:
        // `EMUCAT_CONTAINER_REAL_OVA="<ova path>::<VMDK member name>;…"`.
        for (const [index, spec] of (process.env.EMUCAT_CONTAINER_REAL_OVA ?? '')
          .split(';')
          .filter(Boolean)
          .entries()) {
          // Optionally `<ova>::<member>::<partition>::<root file>::<sha256>`: a representative guest file whose hash
          // the post-workload pass asserts (M5.1, M5-06), for example IO.SYS on Xenix's p1 and ntldr on XP's p1.
          const [file, member, partition, guestFile, guestSha256] = spec.split('::') as [
            string,
            string,
            string?,
            string?,
            string?,
          ];
          const vmName = `RealOva${index}`;
          const fd = openSync(file, 'r');
          realFiles.push(fd);
          const { size, mtimeMs } = statSync(file);
          const digest = createHash('sha256');
          const chunk = Buffer.alloc(8 * MiB);
          for (let at = 0; at < size;) {
            const n = readSync(fd, chunk, 0, Math.min(chunk.length, size - at), at);
            digest.update(chunk.subarray(0, n));
            at += n;
          }
          await insertVm(w.context.pool, { emulatorType: 'virtualbox', vmName });
          const version = await w.insertVirtualVersion(
            {
              sizeBytes: size,
              mtimeMs,
              // Asynchronously: this process also serves SFTP and drives the load, and a synchronous read of a
              // large OVA would stall both (the M5 acceptance saw SSH connections time out while it did).
              async read(at, n) {
                const out = Buffer.alloc(n);
                const { bytesRead } = await readAsync(fd, out, 0, n, at);
                return out.subarray(0, bytesRead);
              },
            },
            digest.digest('hex'),
            { vm: { emulatorType: 'virtualbox', vmName } },
          );
          disks.push({
            base: `/admin/vms/virtualbox/${vmName}/versions/${version.id}/archive`,
            path: member,
            source: 'tar-member',
            kind: 'vmdk-real',
            view: 'physical',
            ...(partition && guestFile && guestSha256
              ? { check: { partition, file: guestFile, sha256: guestSha256.toLowerCase() } }
              : {}),
          });
        }
        const real: Array<[string | undefined, Disk['source']]> = [
          [process.env.EMUCAT_CONTAINER_REAL_SEEKABLE, 'zip-deflated-seekable'],
          [process.env.EMUCAT_CONTAINER_REAL_LEGACY, 'zip-deflated-index'],
        ];
        if (real.some(([file]) => file)) {
          await insertVm(w.context.pool, { emulatorType: '86box', vmName: '486-dos622ita' });
        }
        let master: string | undefined;
        for (const [file, source] of real) {
          if (!file) continue;
          // One master per VM: the second archive is registered as a snapshot of the first.
          const version = await w.insertVersion(readFileSync(file), {
            vm: { emulatorType: '86box', vmName: '486-dos622ita' },
            ...(master
              ? { kind: 'snapshot' as const, parentVersionId: master, snapshotName: 'legacy' }
              : {}),
          });
          master ??= version.id;
          disks.push({
            base: `/admin/vms/86box/486-dos622ita/versions/${version.id}/archive`,
            path: '104mb-dos622ita',
            source,
            kind: 'real',
          });
        }
        const repositoryBefore = tree(w.sftp.directory);

        // ---- The container, as Compose runs it.
        const [[row]] = (await w.context.pool.query('SELECT DATABASE() AS db')) as unknown as [
          Array<{ db: string }>,
        ];
        const database = row?.db as string;
        await w.context.pool.query(`CREATE USER '${dbUser}'@'%' IDENTIFIED BY '${dbPassword}'`);
        await w.context.pool.query(`GRANT ALL PRIVILEGES ON \`${database}\`.* TO '${dbUser}'@'%'`);
        const dir = (sub: string) => {
          const path = join(work, sub);
          mkdirSync(path, { recursive: true });
          return path;
        };
        const media = dir('data/media');
        const notes = dir('data/notes');
        const transfers = dir('data/transfers');
        const socket = dir('socket');
        const ssh = dir('config/repository-ssh');
        writeFileSync(join(ssh, 'id'), readFileSync(w.sftp.clientKeyPath));
        writeFileSync(
          join(ssh, 'known_hosts'),
          `${w.sftp.knownHostsLine(SFTP_HOST_IN_CONTAINER)}\n`,
        );
        const token = join(work, 'config/deployer.token');
        writeFileSync(token, 'stress-test-deployer-token-0123456789abcdef\n');
        const probe = dirname(
          fileURLToPath(new URL('./tools/container-probe.mjs', import.meta.url)),
        );
        const envFile = join(work, 'config/app.env');
        writeFileSync(
          envFile,
          [
            // app.env, as an installation has it
            `DB_HOST=${DB_HOST_IN_CONTAINER}`,
            `DB_PORT=${DB_PORT_IN_CONTAINER}`,
            `DB_NAME=${database}`,
            `DB_USER=${dbUser}`,
            `DB_PASSWORD=${dbPassword}`,
            'COOKIE_SECURE=false',
            'LOG_LEVEL=info',
            // fixed by deploy/compose.yaml
            'NODE_ENV=production',
            'API_HOST=0.0.0.0',
            'API_PORT=4000',
            'STORAGE_PATH=/data/storage',
            'NOTES_PATH=/data/notes',
            'LOG_PRETTY=false',
            'EMUCAT_ENVIRONMENT=stress',
            'TRUST_PROXY=172.31.254.0/24',
            'DEPLOYER_SOCKET=/run/emucat-deployer/deployer.sock',
            'DEPLOYER_TOKEN_FILE=/run/secrets/deployer_token',
            'TRANSFER_STAGING_PATH=/data/transfers',
            'REPOSITORY_SSH_PRIVATE_KEY_PATH=/run/secrets/repository-ssh/id',
            'REPOSITORY_SSH_KNOWN_HOSTS_PATH=/run/secrets/repository-ssh/known_hosts',
            // the measurement probe only
            // (and, when diagnosing, Node's own report of a fatal error or an uncaught exception, on stderr)
            `NODE_OPTIONS=--import=/probe/container-probe.mjs${
              process.env.EMUCAT_CONTAINER_NODE_REPORT === '1'
                ? ' --report-uncaught-exception --report-on-fatalerror --report-filename=stderr'
                : ''
            }`,
          ].join('\n') + '\n',
        );
        docker(
          'run',
          '--detach',
          '--name',
          name,
          '--read-only',
          '--init',
          '--security-opt',
          'no-new-privileges:true',
          '--cap-drop',
          'ALL',
          '--memory',
          '1g',
          '--pids-limit',
          '512',
          '--tmpfs',
          '/tmp:size=64m,mode=1777',
          '--user',
          '1000:1000',
          '--group-add',
          '990',
          '--env-file',
          envFile,
          ...(NETWORK ? ['--network', NETWORK] : []),
          '--add-host',
          'host.docker.internal:host-gateway',
          '--publish',
          '127.0.0.1::4000',
          '--volume',
          `${media}:/data/storage`,
          '--volume',
          `${notes}:/data/notes`,
          '--volume',
          `${transfers}:/data/transfers`,
          '--volume',
          `${socket}:/run/emucat-deployer:ro`,
          '--volume',
          `${ssh}:/run/secrets/repository-ssh:ro`,
          '--volume',
          `${token}:/run/secrets/deployer_token:ro`,
          '--volume',
          `${probe}:/probe:ro`,
          IMAGE,
        );
        started = true;
        const port = Number(docker('port', name, '4000/tcp').split('\n')[0]?.split(':').at(-1));
        const origin = `http://127.0.0.1:${port}`;
        const inspect = (format: string) => docker('inspect', '--format', format, name);
        for (let i = 0; ; i += 1) {
          const ready = await fetch(`${origin}/api/v1/ready`).then(
            (r) => r.ok,
            () => false,
          );
          if (ready) break;
          if (i > 120) throw new Error(`not ready: ${docker('logs', '--tail', '50', name)}`);
          await sleep(500);
        }
        const security = {
          image: IMAGE,
          imageId: inspect('{{.Image}}'),
          user: inspect('{{.Config.User}}'),
          readOnlyRootfs: inspect('{{.HostConfig.ReadonlyRootfs}}'),
          capDrop: inspect('{{.HostConfig.CapDrop}}'),
          securityOpt: inspect('{{.HostConfig.SecurityOpt}}'),
          privileged: inspect('{{.HostConfig.Privileged}}'),
          memoryLimit: Number(inspect('{{.HostConfig.Memory}}')),
          memorySwap: Number(inspect('{{.HostConfig.MemorySwap}}')),
          pidsLimit: Number(inspect('{{.HostConfig.PidsLimit}}')),
          init: inspect('{{.HostConfig.Init}}'),
          cgroupMemoryMax: docker('exec', name, 'cat', '/sys/fs/cgroup/memory.max'),
          processIds: docker('exec', name, 'id'),
        };
        expect(security).toMatchObject({
          user: '1000:1000',
          readOnlyRootfs: 'true',
          capDrop: '[ALL]',
          privileged: 'false',
          memoryLimit: LIMIT_BYTES,
          pidsLimit: 512,
          cgroupMemoryMax: String(LIMIT_BYTES),
        });

        // ---- The browser.
        const login = await fetch(`${origin}/api/v1/auth/login`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ username: 'admin', password: ADMIN_PASSWORD }),
        });
        expect(login.status).toBe(200);
        const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] as string;
        const csrf = ((await login.json()) as { csrfToken: string }).csrfToken;

        // ---- Preflight, from the API container's own network: the database and the repository, before any load.
        const readyBody = (await (await fetch(`${origin}/api/v1/ready`)).json()) as {
          checks: Record<string, string>;
        };
        const serverTest = await fetch(
          `${origin}/api/v1/admin/repositories/${w.repository.id}/server-test`,
          { method: 'POST', headers: { cookie, 'x-csrf-token': csrf } },
        );
        const serverTestBody = (await serverTest.json()) as {
          ok?: boolean;
          error?: { code?: string } | null;
          hostKeyFingerprint?: string | null;
          steps?: Array<{ step: string; ok: boolean | null }>;
        };
        const preflight = {
          network: NETWORK ?? 'default bridge',
          database: {
            host: DB_HOST_IN_CONTAINER,
            port: DB_PORT_IN_CONTAINER,
            checks: readyBody.checks,
          },
          repository: {
            host: SFTP_HOST_IN_CONTAINER,
            port: w.sftp.port,
            listenHost: w.sftp.host,
            status: serverTest.status,
            ok: serverTestBody.ok ?? false,
            error: serverTestBody.error?.code ?? null,
            hostKeyFingerprint: serverTestBody.hostKeyFingerprint ?? null,
            steps: (serverTestBody.steps ?? []).map(({ step, ok }) => ({ step, ok })),
          },
        };
        console.log(`PREFLIGHT ${JSON.stringify(preflight)}`);
        expect(
          preflight.database.checks,
          'database reachable from the API container',
        ).toMatchObject({ database: 'ok', migrations: 'ok' });
        expect(
          preflight.repository,
          'repository reachable, host key verified, from the API container',
        ).toMatchObject({ status: 200, ok: true });

        interface Outcome {
          status: number;
          code: string | null;
          body: Buffer;
        }
        const latencies: Record<string, number[]> = {};
        const outcomes: Record<string, number> = {};
        const unexpected: string[] = [];
        const refused = (code: string | null) => code !== null && /_busy$/.test(code);
        const tally = (what: string, status: number, code: string | null) => {
          const kind =
            status < 400
              ? 'ok'
              : refused(code)
                ? 'refused'
                : code === 'disk_preparation_required'
                  ? 'needs-preparation'
                  : 'failed';
          const key = `${what} ${kind}${kind === 'ok' ? '' : ` ${status} ${code}`}`;
          outcomes[key] = (outcomes[key] ?? 0) + 1;
          if (kind === 'failed') unexpected.push(key);
        };
        async function call(
          what: string,
          path: string,
          options: { method?: string; body?: unknown; signal?: AbortSignal } = {},
        ): Promise<Outcome> {
          const begun = performance.now();
          const response = await fetch(`${origin}/api/v1${path}`, {
            method: options.method ?? 'GET',
            headers: {
              cookie,
              ...(options.body ? { 'content-type': 'application/json', 'x-csrf-token': csrf } : {}),
            },
            ...(options.body ? { body: JSON.stringify(options.body) } : {}),
            ...(options.signal ? { signal: options.signal } : {}),
          });
          const body = Buffer.from(await response.arrayBuffer());
          (latencies[what] ??= []).push(performance.now() - begun);
          let code: string | null = null;
          if (response.status >= 400) {
            try {
              code =
                (JSON.parse(body.toString()) as { error?: { code?: string } }).error?.code ?? null;
            } catch {
              code = `http ${response.status}`;
            }
          }
          tally(what, response.status, code);
          return { status: response.status, code, body };
        }
        const dq = (disk: Disk, extra: Record<string, string> = {}) =>
          new URLSearchParams({
            view: disk.view ?? 'logical',
            path: disk.path,
            ...extra,
          }).toString();
        const q = (path: string, extra: Record<string, string> = {}) =>
          new URLSearchParams({ view: 'logical', path, ...extra }).toString();
        const opened: Array<[Disk, string]> = [];

        async function browse(disk: Disk, reads: number) {
          const summary = await call(`summary ${disk.kind}`, `${disk.base}/disk?${dq(disk)}`);
          if (summary.status !== 200) return;
          const parsed = JSON.parse(summary.body.toString()) as {
            entry: { source: string };
            partitions: Array<{ id: string; filesystem: { status: string } }>;
          };
          opened.push([disk, parsed.entry.source]);
          for (const partition of parsed.partitions.filter(
            (p) => p.filesystem.status === 'supported',
          )) {
            const listing = await call(
              `list ${disk.kind}`,
              `${disk.base}/disk/entries?${dq(disk, { partition: partition.id, guestPath: '[]' })}`,
            );
            if (listing.status !== 200) continue;
            const names = (
              JSON.parse(listing.body.toString()) as {
                entries: Array<{ name: string; type: string; readable: boolean }>;
              }
            ).entries
              .filter((e) => e.type === 'file' && e.readable)
              .map((e) => e.name);
            await Promise.all(
              names.slice(0, reads).map((file, index) =>
                call(
                  `${index % 2 ? 'download' : 'preview'} ${disk.kind}`,
                  `${disk.base}/disk/entry/${index % 2 ? 'download' : 'preview'}?${dq(disk, {
                    partition: partition.id,
                    guestPath: JSON.stringify([file]),
                    ...(index % 2 ? {} : { kind: 'hex' }),
                  })}`,
                ),
              ),
            );
          }
        }

        async function prepare(disk: Disk) {
          const first = await call(`summary ${disk.kind}`, `${disk.base}/disk?${dq(disk)}`);
          if (first.status === 200) return true;
          const post = await call('prepare', `${disk.base}/disk/preparations`, {
            method: 'POST',
            body: { view: 'logical', path: disk.path },
          });
          if (post.status >= 400) return false;
          let p = JSON.parse(post.body.toString()) as { id: string; state: string };
          while (!['ready', 'failed', 'cancelled'].includes(p.state)) {
            await sleep(250);
            const polled = await call('poll', `${disk.base}/disk/preparations/${p.id}`);
            p = JSON.parse(polled.body.toString()) as { id: string; state: string };
          }
          tally(`prepared ${p.state}`, p.state === 'ready' ? 200 : 500, p.state);
          return p.state === 'ready';
        }

        /** Requests a person abandons: each is aborted a few milliseconds after it starts. */
        async function cancelled(disk: Disk, path: string, afterMs: number) {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), afterMs);
          try {
            await call(`cancelled ${disk.kind}`, path, { signal: controller.signal });
          } catch {
            outcomes['cancelled (aborted by the client)'] =
              (outcomes['cancelled (aborted by the client)'] ?? 0) + 1;
          } finally {
            clearTimeout(timer);
          }
        }

        // ---- Sampling: the container's memory accounting, the repository's connections, readiness.
        const cgroup = () => {
          const [current, peak, events, stat] = docker(
            'exec',
            name,
            'sh',
            '-c',
            'cat /sys/fs/cgroup/memory.current; cat /sys/fs/cgroup/memory.peak; ' +
              "grep -E '^(oom|oom_kill) ' /sys/fs/cgroup/memory.events | tr '\\n' ' '; echo; " +
              "grep -E '^(anon|file) ' /sys/fs/cgroup/memory.stat | tr '\\n' ' '",
          ).split('\n');
          return { current: Number(current), peak: Number(peak), events, stat };
        };
        const tmpFiles = () => docker('exec', name, 'find', '/tmp', '-mindepth', '1');
        const baseline = cgroup();
        const samples: Array<{ t: number; current: number; connections: number; handles: number }> =
          [];
        const tmpSeen = new Set<string>();
        let sampling = true;
        // The harness's own event loop also serves the repository (the in-process SFTP server): its stalls are
        // recorded, to tell them apart from the API's.
        const harnessStalls: Array<{ at: number; ms: number }> = [];
        let lastTick = Date.now();
        const stallTimer = setInterval(() => {
          const now = Date.now();
          if (now - lastTick > 1100) harnessStalls.push({ at: now, ms: now - lastTick - 100 });
          lastTick = now;
        }, 100);
        const sampler = (async () => {
          while (sampling) {
            const { current } = cgroup();
            samples.push({
              t: Date.now(),
              current,
              connections: w.sftp.openConnections(),
              handles: w.sftp.openHandles(),
            });
            for (const line of tmpFiles().split('\n').filter(Boolean)) tmpSeen.add(line);
            await sleep(1000);
          }
        })();
        const readiness: number[] = [];
        let readyFailures = 0;
        const prober = (async () => {
          while (sampling) {
            const begun = performance.now();
            const ok = await fetch(`${origin}/api/v1/ready`, {
              signal: AbortSignal.timeout(5000),
            }).then(
              (r) => r.ok,
              () => false,
            );
            readiness.push(performance.now() - begun);
            if (!ok) readyFailures += 1;
            await sleep(250);
          }
        })();

        const legacy = disks.filter((d) => d.kind === 'legacy');
        const byKind = (...kinds: Disk['kind'][]) => disks.filter((d) => kinds.includes(d.kind));
        const phases: Array<{ rounds: Array<{ ms: number }>; idleAfter: unknown }> = [];
        for (const [phaseIndex, rounds] of ROUNDS.entries()) {
          const phase: (typeof phases)[number] = { rounds: [], idleAfter: null };
          const phaseBegun = performance.now();
          for (
            let round = 0;
            round < rounds || (phaseIndex === 0 && performance.now() - phaseBegun < SUSTAIN_MS);
            round += 1
          ) {
            const begun = performance.now();
            await Promise.all([
              (async () => {
                const ready = await Promise.all(legacy.map(prepare));
                await Promise.all(legacy.filter((_, i) => ready[i]).map((d) => browse(d, 8)));
              })(),
              ...byKind('seekable', 'seekable-ntfs').map((d) => browse(d, 8)),
              ...byKind('real').map(async (d) => {
                if (d.source === 'zip-deflated-index') await prepare(d);
                await browse(d, 8);
              }),
              ...byKind('stored', 'stored-ntfs').map((d) => browse(d, 12)),
              ...byKind('memory').map((d) => browse(d, 6)),
              // M5: VMDK disks, the legacy-indexed one prepared first (once; later rounds find it ready).
              ...byKind('vmdk', 'vmdk-ntfs', 'vmdk-real').map((d) => browse(d, 8)),
              ...byKind('vmdk-legacy').map(async (d) => {
                if (await prepare(d)) await browse(d, 8);
              }),
              call('image preview', `${base}/entry/preview?${q('one.png', { kind: 'image' })}`),
              call('image preview', `${base}/entry/preview?${q('two.png', { kind: 'image' })}`),
              call('text preview', `${base}/entry/preview?${q('notes.txt', { kind: 'text' })}`),
              call(
                'hex preview',
                `${base}/entry/preview?${q('big-a', { kind: 'hex', offset: String(12 * MiB) })}`,
              ),
              ...Array.from({ length: 6 }, (_, i) =>
                call('catalog', ['/catalog/vms', '/admin/summary', '/admin/vms'][i % 3] as string),
              ),
              ...byKind('seekable', 'seekable-ntfs', 'legacy', 'vmdk', 'vmdk-ntfs').map((d, i) =>
                cancelled(
                  d,
                  `${d.base}/disk/entry/download?${dq(d, { partition: 'p1', guestPath: '["README.TXT"]' })}`,
                  5 + i * 7,
                ),
              ),
            ]);
            phase.rounds.push({ ms: Math.round(performance.now() - begun) });
          }
          // Idle for longer than a disk session lives unused: every session closes, and its connection with it.
          await sleep(IDLE_WAIT_MS);
          phase.idleAfter = {
            memory: cgroup(),
            repositoryConnections: w.sftp.openConnections(),
            repositoryHandles: w.sftp.openHandles(),
          };
          phases.push(phase);
        }

        // ---- After the load: every image opens as it should, and reads the right bytes, once capacity is free.
        const after: Array<{
          path: string;
          source: string;
          attempts: number;
          check: string | null;
        }> = [];
        for (const disk of disks) {
          let attempts = 0;
          let source = '';
          for (; attempts < 20 && !source; attempts += 1) {
            if (disk.source === 'zip-deflated-index' && !(await prepare(disk))) {
              await sleep(1000);
              continue;
            }
            const summary = await call('summary after', `${disk.base}/disk?${dq(disk)}`);
            if (summary.status === 200) {
              source = (JSON.parse(summary.body.toString()) as { entry: { source: string } }).entry
                .source;
            } else await sleep(1000);
          }
          let check: string | null = null;
          if (disk.check) {
            const file = await call(
              'download after',
              `${disk.base}/disk/entry/download?${dq(disk, {
                partition: disk.check.partition,
                guestPath: JSON.stringify([disk.check.file]),
              })}`,
            );
            check = file.status === 200 ? sha256(file.body) : `${file.status} ${file.code}`;
            expect(check, `${disk.path} ${disk.check.file}`).toBe(disk.check.sha256);
          }
          after.push({ path: disk.path, source, attempts, check });
          expect(source, disk.path).toBe(disk.source);
        }
        await sleep(IDLE_WAIT_MS);
        sampling = false;
        clearInterval(stallTimer);
        await Promise.all([sampler, prober]);
        const handshakes = w.sftp.handshakes();
        const slowHandshake = (h: (typeof handshakes)[number]) =>
          h.readyAt === null
            ? h.closedAt === null || h.closedAt - h.acceptedAt > 2000
            : h.readyAt - h.acceptedAt > 2000;
        const final = cgroup();
        const restarts = Number(inspect('{{.RestartCount}}'));
        const oomKilled = inspect('{{.State.OOMKilled}}');
        const running = inspect('{{.State.Running}}');
        const containerDiff = docker('diff', name);
        const captured = spawnSync('docker', ['logs', name], {
          encoding: 'utf8',
          maxBuffer: 256 * MiB,
        });
        const logs = `${captured.stdout}\n${captured.stderr}`;
        const probes = logs
          .split('\n')
          .filter((line) => line.startsWith('EMUCAT_PROBE '))
          .map((line) => JSON.parse(line.slice('EMUCAT_PROBE '.length)) as Record<string, number>);
        const opens = opened.reduce<Record<string, number>>((all, [disk, source]) => {
          const key = `${disk.kind} → ${source}`;
          all[key] = (all[key] ?? 0) + 1;
          return all;
        }, {});
        const sum = (filter: (key: string) => boolean) =>
          Object.entries(outcomes)
            .filter(([key]) => filter(key))
            .reduce((total, [, n]) => total + n, 0);
        // Connection correlation (M5-05): each failed repository connection attempt the API logged, with the test
        // repository's record of the same TCP connection when one has the attempt's source port as its peer port (on
        // native Linux there is no address translation between them; on Docker Desktop there is, so none matches),
        // and each request that failed 502, with its request id and its start and end.
        const logLines = logs
          .split('\n')
          .filter((line) => line.startsWith('{'))
          .map((line) => {
            try {
              return JSON.parse(line) as Record<string, unknown>;
            } catch {
              return null;
            }
          })
          .filter((line): line is Record<string, unknown> => line !== null);
        const failedAttempts = logLines
          .filter((line) => line.msg === 'Repository connection attempt did not complete')
          .map((line) => {
            const endedAt = Number(line.time);
            const localPort = typeof line.localPort === 'number' ? line.localPort : null;
            const fixture =
              localPort === null
                ? null
                : (handshakes.find(
                    (h) => h.remotePort === localPort && Math.abs(h.acceptedAt - endedAt) < 120_000,
                  ) ?? null);
            return {
              startedAt: new Date(endedAt - Number(line.elapsedMs)).toISOString(),
              endedAt: new Date(endedAt).toISOString(),
              outcome: line.outcome,
              code: line.code,
              elapsedMs: line.elapsedMs,
              tcpConnectedMs: line.tcpConnectedMs,
              handshakeMs: line.handshakeMs,
              localPort,
              fixture: fixture && {
                acceptedAt: new Date(fixture.acceptedAt).toISOString(),
                remoteAddress: fixture.remoteAddress,
                readyMs: fixture.readyAt === null ? null : fixture.readyAt - fixture.acceptedAt,
                closedMs: fixture.closedAt === null ? null : fixture.closedAt - fixture.acceptedAt,
              },
            };
          });
        const failedRequests = logLines
          .filter(
            (line) =>
              line.msg === 'request completed' &&
              (line.res as { statusCode?: number } | undefined)?.statusCode === 502,
          )
          .map((line) => ({
            reqId: line.reqId,
            path: String((line.req as { url?: string } | undefined)?.url ?? '').split('?')[0],
            startedAt: new Date(Number(line.time) - Number(line.responseTime)).toISOString(),
            endedAt: new Date(Number(line.time)).toISOString(),
            responseTimeMs: Math.round(Number(line.responseTime)),
          }));
        const result = {
          preflight,
          security,
          connections: { failedAttempts, failedRequests },
          harness: {
            stallsOver1s: harnessStalls.map(({ at, ms }) => ({
              at: new Date(at).toISOString(),
              ms,
            })),
            repositoryConnections: handshakes.length,
            repositoryHandshakesNotReady: handshakes.filter((h) => h.readyAt === null).length,
            repositoryHandshakesSlow: handshakes.filter(slowHandshake).map((h) => ({
              acceptedAt: new Date(h.acceptedAt).toISOString(),
              readyMs: h.readyAt === null ? null : h.readyAt - h.acceptedAt,
              closedMs: h.closedAt === null ? null : h.closedAt - h.acceptedAt,
              remoteAddress: h.remoteAddress,
              remotePort: h.remotePort,
            })),
          },
          limitBytes: LIMIT_BYTES,
          container: {
            baselineBytes: baseline.current,
            peakBytes: final.peak,
            peakMiB: Math.round(final.peak / MiB),
            maxSampledBytes: Math.max(...samples.map((s) => s.current)),
            finalBytes: final.current,
            finalStat: final.stat,
            memoryEvents: final.events,
            restarts,
            oomKilled,
            running,
          },
          process: {
            baselineRssMiB: Math.round((probes[0]?.rss ?? 0) / MiB),
            peakRssMiB: Math.round(Math.max(...probes.map((p) => p.rss ?? 0)) / MiB),
            finalRssMiB: Math.round((probes.at(-1)?.rss ?? 0) / MiB),
            peakHeapMiB: Math.round(Math.max(...probes.map((p) => p.heapUsed ?? 0)) / MiB),
            peakExternalMiB: Math.round(
              Math.max(...probes.map((p) => (p.external ?? 0) + (p.arrayBuffers ?? 0))) / MiB,
            ),
            threadsBaseline: probes[0]?.threads,
            threadsPeak: Math.max(...probes.map((p) => p.threads ?? 0)),
            threadsFinal: probes.at(-1)?.threads,
            eventLoopDelayMs: {
              p50OfSecondlyP99: round2(
                percentile(
                  probes.map((p) => p.eldP99 ?? 0),
                  50,
                ),
              ),
              p99OfSecondlyP99: round2(
                percentile(
                  probes.map((p) => p.eldP99 ?? 0),
                  99,
                ),
              ),
              max: round2(Math.max(...probes.map((p) => p.eldMax ?? 0))),
            },
            probeSeconds: probes.length,
          },
          repository: {
            peakConnections: Math.max(...samples.map((s) => s.connections)),
            peakHandles: Math.max(...samples.map((s) => s.handles)),
            final: { connections: w.sftp.openConnections(), handles: w.sftp.openHandles() },
          },
          readiness: {
            probes: readiness.length,
            failures: readyFailures,
            p50Ms: round2(percentile(readiness, 50)),
            p99Ms: round2(percentile(readiness, 99)),
            maxMs: round2(Math.max(...readiness)),
          },
          latencyMs: Object.fromEntries(
            Object.entries(latencies).map(([what, values]) => [
              what,
              {
                n: values.length,
                p50: round2(percentile(values, 50)),
                p99: round2(percentile(values, 99)),
                max: round2(Math.max(...values)),
              },
            ]),
          ),
          requests: {
            ok: sum((k) => k.endsWith(' ok')),
            refused: sum((k) => k.includes(' refused ')),
            needsPreparation: sum((k) => k.includes(' needs-preparation ')),
            cancelledByClient: outcomes['cancelled (aborted by the client)'] ?? 0,
            unexpected: unexpected.length,
          },
          outcomes,
          opens,
          after,
          // Every disk is reopened after the load; those with a configured guest file are hashed too. Each check is
          // asserted as it runs, so a result written here had every configured check executed and matching.
          afterSummary: {
            reopened: after.length,
            guestHashesConfigured: disks.filter((d) => d.check).length,
            guestHashesExecuted: after.filter((a) => a.check !== null).length,
          },
          phases,
          diskless: {
            tmpFilesSeen: [...tmpSeen],
            containerDiff,
            media: tree(media),
            notes: tree(notes),
            transfers: tree(transfers),
            repositoryUnchanged:
              JSON.stringify(tree(w.sftp.directory)) === JSON.stringify(repositoryBefore),
          },
          logLevels: {
            error: (logs.match(/"level":50/g) ?? []).length,
            fatal: (logs.match(/"level":60/g) ?? []).length,
            seekIndexRejected: (logs.match(/Seek index rejected/g) ?? []).length,
            // What the error lines are: message, response status, error code.
            errorLines: logs
              .split(/\r?\n/)
              .filter((line) => /"level":(50|60)/.test(line))
              .reduce<Record<string, number>>((all, line) => {
                const entry = JSON.parse(line) as {
                  msg?: string;
                  res?: { statusCode?: number };
                  err?: { code?: string; statusCode?: number };
                };
                const key = [
                  entry.msg,
                  entry.res?.statusCode ?? entry.err?.statusCode,
                  entry.err?.code,
                ]
                  .filter((part) => part !== undefined)
                  .join(' ');
                all[key] = (all[key] ?? 0) + 1;
                return all;
              }, {}),
          },
        };
        const out = process.env.EMUCAT_CONTAINER_STRESS_OUT;
        if (out) writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
        console.log(JSON.stringify(result, null, 2));

        // Bounded, alive, never killed.
        expect(result.container).toMatchObject({
          restarts: 0,
          oomKilled: 'false',
          running: 'true',
        });
        expect(final.events).toMatch(/oom 0 oom_kill 0/);
        expect(final.peak).toBeLessThan(LIMIT_BYTES);
        // Responsive throughout: every readiness probe answered within its 5 s timeout.
        expect(readyFailures).toBe(0);
        // Served, or refused for being busy, never failed; and mostly served.
        expect(unexpected).toEqual([]);
        expect(result.requests.ok).toBeGreaterThan(4 * result.requests.refused);
        for (const kind of [
          'legacy',
          'seekable',
          'seekable-ntfs',
          'stored',
          'stored-ntfs',
          'memory',
          'vmdk',
          'vmdk-ntfs',
          'vmdk-legacy',
          ...(disks.some((d) => d.kind === 'vmdk-real') ? ['vmdk-real'] : []),
        ]) {
          expect(
            Object.keys(opens).some((key) => key.startsWith(`${kind} →`)),
            kind,
          ).toBe(true);
          expect(outcomes[`list ${kind} ok`] ?? 0, `listings of ${kind}`).toBeGreaterThan(0);
        }
        for (const what of ['image preview', 'text preview', 'hex preview', 'catalog']) {
          expect(outcomes[`${what} ok`] ?? 0, what).toBeGreaterThan(0);
        }
        // Every image opened as it should whenever it opened: never a silent fallback.
        for (const [disk, source] of opened) expect(source, disk.path).toBe(disk.source);
        expect(result.logLevels.seekIndexRejected).toBe(0);
        expect(result.logLevels.fatal).toBe(0);
        // Every error line is a refusal for being busy, the limits working; nothing failed.
        for (const key of Object.keys(result.logLevels.errorLines))
          expect(key).toMatch(/\b503\b|busy/);
        // Released: after each idle wait, no repository connection or handle is left.
        for (const phase of phases) {
          expect(phase.idleAfter).toMatchObject({ repositoryConnections: 0, repositoryHandles: 0 });
        }
        expect(result.repository.final).toEqual({ connections: 0, handles: 0 });
        // Diskless: nothing written to /tmp, the root filesystem, media, notes, transfers or the repository.
        expect(result.diskless).toMatchObject({
          tmpFilesSeen: [],
          media: [],
          notes: [],
          // Only the staging layout the API creates at startup (Staging.prepare), empty.
          transfers: ['clones dir', 'transfers dir'],
          repositoryUnchanged: true,
        });
      } finally {
        if (started) {
          // Keeps the container's own log (as on a failure, which removal would otherwise lose) where asked.
          const logsOut = process.env.EMUCAT_CONTAINER_LOGS_OUT;
          if (logsOut) {
            const captured = spawnSync('docker', ['logs', name], {
              encoding: 'utf8',
              maxBuffer: 256 * 1024 * 1024,
            });
            const state = spawnSync('docker', ['inspect', '--format', '{{json .State}}', name], {
              encoding: 'utf8',
            });
            writeFileSync(
              logsOut,
              `STATE ${state.stdout}\n--- stdout ---\n${captured.stdout}\n--- stderr ---\n${captured.stderr}`,
            );
          }
          try {
            docker('rm', '--force', '--volumes', name);
          } catch {
            // already gone
          }
        }
        await w.context.pool.query(`DROP USER IF EXISTS '${dbUser}'@'%'`).catch(() => undefined);
        rmSync(work, { recursive: true, force: true });
      }
    },
  );
});

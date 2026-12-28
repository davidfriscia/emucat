/**
 * Registration with nothing simulated: the compiled agent, the real API on a real database, and a real
 * OpenSSH server in a container. Every VM here is a disposable directory this file creates, and it
 * proves after each failure that the source was not touched.
 *
 * Run with `pnpm test:e2e`, which builds the agent first. It needs MariaDB, Docker and `ssh-keygen`, and
 * runs on Windows only, until another platform has a credential store.
 */
import { spawn, execFile, execFileSync, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { cp, mkdir, mkdtemp, open, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import type { AddressInfo, Socket } from 'node:net';
import { createConnection, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import {
  adminVmRoute,
  discoveryOperationSchema,
  discoveryStateResponseSchema,
  executionOptionsResponseSchema,
  isRegistrationTerminal,
  mediaConfirmationsSchema,
  packageOperationSchema,
  pairingRequestReviewSchema,
  registrationOperationSchema,
  remasterOperationSchema,
  remoteSessionSchema,
  restoreOperationSchema,
  vmSessionSchema,
  repositoryListResponseSchema,
  repositorySummarySchema,
  type RegistrationOperation,
} from '@emucat/contracts';
import type { FastifyInstance } from 'fastify';
import type { RowDataPacket } from 'mysql2/promise';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AgentHub } from '../src/agents/hub.js';
import { SshRepositoryAccess } from '../src/repository-access/ssh.js';
import { GENEROUS_RATE_LIMITS, waitFor } from '../test/agent-helpers.js';
import {
  insertMedia,
  signedInAdmin,
  ADMIN_PASSWORD,
  startBrowserApp,
  TestClient,
  type BrowserTestContext,
} from '../test/browser-app.js';

const profile = process.env.EMUCAT_AGENT_E2E_PROFILE ?? 'debug';
const AGENT_BINARY =
  process.env.EMUCAT_AGENT_E2E_BINARY ??
  resolve(import.meta.dirname, `../../../agent/target/${profile}/emucat-agent.exe`);
const IMAGE = 'emucat-sftp-test:local';
const IMAGE_CONTEXT = resolve(import.meta.dirname, '../../../infra/docker/sftp-test');
const LONG = 180_000;

function foregroundWindow(activateBrowserTitle?: string): {
  window: number;
  pid: number;
  title: string;
} {
  return JSON.parse(
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `[Console]::OutputEncoding = [Text.Encoding]::UTF8;
        Add-Type -Name Window -Namespace Fixture -MemberDefinition '
        [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
        [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, System.Text.StringBuilder text, int length);';
        if ($env:EMUCAT_TEST_BROWSER_TITLE) {
          $null = (New-Object -ComObject WScript.Shell).AppActivate($env:EMUCAT_TEST_BROWSER_TITLE);
          Start-Sleep -Milliseconds 250;
        }
        $window = [Fixture.Window]::GetForegroundWindow(); $owner = [uint32]0;
        $null = [Fixture.Window]::GetWindowThreadProcessId($window, [ref]$owner);
        $title = New-Object System.Text.StringBuilder 512;
        $null = [Fixture.Window]::GetWindowText($window, $title, $title.Capacity);
        @{window=$window.ToInt64();pid=$owner;title=$title.ToString()} | ConvertTo-Json -Compress`,
      ],
      {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 10_000,
        env: { ...process.env, EMUCAT_TEST_BROWSER_TITLE: activateBrowserTitle ?? '' },
      },
    ),
  ) as { window: number; pid: number; title: string };
}

function docker(...args: string[]): string {
  return execFileSync('docker', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

async function dosBootReceipt(
  path: string,
  marker = 'EMUVER  TXT',
  renameTo?: string,
): Promise<string | null> {
  const file = await open(path, renameTo ? 'r+' : 'r');
  try {
    const read = async (position: number, length: number) => {
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await file.read(buffer, 0, length, position);
      if (bytesRead !== length) throw new Error('Incomplete disposable DOS test disk');
      return buffer;
    };
    const mbr = await read(0, 512);
    const slot = [446, 462, 478, 494].find((offset) => mbr[offset + 4] === 6);
    if (slot === undefined) throw new Error('Expected the disposable FAT16 test partition');
    const partition = mbr.readUInt32LE(slot + 8) * 512;
    const bpb = await read(partition, 512);
    const entries = bpb.readUInt16LE(17);
    if (bpb.readUInt16LE(11) !== 512 || entries === 0 || entries > 4096)
      throw new Error('Invalid DOS fixture geometry');
    const root = partition + (bpb.readUInt16LE(14) + bpb[16]! * bpb.readUInt16LE(22)) * 512;
    const directory = await read(root, entries * 32);
    for (let offset = 0; offset < directory.length; offset += 32) {
      if (directory.subarray(offset, offset + 11).toString('ascii') !== marker) continue;
      const cluster = directory.readUInt16LE(offset + 26);
      const size = directory.readUInt32LE(offset + 28);
      if (cluster < 2 || !size || size > 512 || !bpb[13]) return null;
      const start = root + Math.ceil((entries * 32) / 512) * 512 + (cluster - 2) * bpb[13] * 512;
      const receipt = (await read(start, size)).toString('ascii');
      if (renameTo) {
        const name = Buffer.from(renameTo, 'ascii');
        if (name.length !== 11) throw new Error('Invalid DOS test marker name');
        const { bytesWritten } = await file.write(name, 0, name.length, root + offset);
        if (bytesWritten !== name.length) throw new Error('Incomplete DOS marker write');
      }
      return receipt;
    }
    return null;
  } finally {
    await file.close();
  }
}

function executionTokens(agent: number, emulator: number) {
  const script = `
        $ErrorActionPreference = 'Stop'
        Add-Type -TypeDefinition @'
        using System;
        using System.Diagnostics;
        using System.ComponentModel;
        using System.Security.Principal;
        using System.Runtime.InteropServices;
        public static class EmuCatTokenEvidence {
          [DllImport("advapi32.dll", SetLastError = true)]
          static extern bool OpenProcessToken(IntPtr process, int access, out IntPtr token);
          [DllImport("advapi32.dll", SetLastError = true)]
          static extern bool GetTokenInformation(IntPtr token, int kind, out int flag, int size, out int written);
          [DllImport("kernel32.dll")]
          static extern bool CloseHandle(IntPtr handle);
          static int Flag(IntPtr token, int kind) {
            int flag, written;
            if (!GetTokenInformation(token, kind, out flag, sizeof(int), out written))
              throw new Win32Exception();
            return flag;
          }
          public static object[] Read(int id) {
            using (var process = Process.GetProcessById(id)) {
              IntPtr token;
              if (!OpenProcessToken(process.Handle, 8, out token)) throw new Win32Exception();
              try {
                using (var user = new WindowsIdentity(token)) {
                  return new object[] { user.User.Value, Flag(token, 20), Flag(token, 29) };
                }
              } finally { CloseHandle(token); }
            }
          }
        }
'@
        $agentToken = [EmuCatTokenEvidence]::Read(${agent})
        $emulatorToken = [EmuCatTokenEvidence]::Read(${emulator})
        ConvertTo-Json -Compress -InputObject @($agentToken, $emulatorToken)`;
  return JSON.parse(
    execFileSync(
      'powershell.exe',
      ['-NoProfile', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
      { encoding: 'utf8' },
    ),
  ) as [[string, number, number], [string, number, number]];
}

function generateKey(path: string): void {
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-C', 'emucat-e2e', '-N', '', '-f', path]);
}

function fingerprintOf(path: string): string {
  return execFileSync('ssh-keygen', ['-lf', `${path}.pub`], { encoding: 'utf8' }).split(
    ' ',
  )[1] as string;
}

class SftpServer {
  container = `emucat-e2e-sftp-${randomUUID().slice(0, 8)}`;
  port = 0;

  constructor(
    private readonly clientKey: string,
    private readonly hostKey: string,
  ) {}

  async start(hostKey = this.hostKey): Promise<void> {
    docker(
      'run',
      '-d',
      '--rm',
      '--name',
      this.container,
      '-p',
      this.port ? `127.0.0.1:${this.port}:22` : '127.0.0.1:0:22',
      '--tmpfs',
      '/srv/sftp/repo:size=2g',
      '-e',
      `HOST_KEY_B64=${readFileSync(hostKey).toString('base64')}`,
      '-e',
      `AUTHORIZED_KEY=${readFileSync(`${this.clientKey}.pub`, 'utf8').trim()}`,
      IMAGE,
    );
    this.port = Number(docker('port', this.container, '22/tcp').split(':').pop());
    await waitFor(
      () => {
        try {
          return docker('logs', this.container).length >= 0 && this.listening();
        } catch {
          return false;
        }
      },
      'the SFTP server to start',
      30_000,
    );
  }

  private listening(): boolean {
    const logs = execFileSync('docker', ['logs', this.container], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return /Server listening/.test(logs) || this.exec('pgrep sshd').length > 0;
  }

  stop(): void {
    try {
      docker('rm', '-f', this.container);
    } catch {
      // Already gone.
    }
  }

  exec(command: string): string {
    return docker('exec', this.container, 'sh', '-c', command);
  }

  /**
   * Holds the next archive upload once its first bytes are in the repository: the SFTP sessions are stopped
   * (SIGSTOP) from inside the container, which watches the staging area every 10 ms, so a test acts while the
   * upload is certainly under way instead of hoping to poll at the right moment. Call it before the upload
   * starts; it resolves once the upload is held. `releaseUploads` lets the sessions go on.
   */
  async holdUploads(scope: 'archives' | 'emulator-packages' = 'archives'): Promise<void> {
    await promisify(execFile)('docker', [
      'exec',
      this.container,
      'timeout',
      '120',
      'sh',
      '-c',
      `until [ -n "$(find /srv/sftp/repo/${scope}/.staging -type f -size +0c 2>/dev/null | head -n 1)" ]; do sleep 0.01; done; pkill -STOP -f 'sshd.*emucat'`,
    ]);
  }

  releaseUploads(): void {
    try {
      this.exec("pkill -CONT -f 'sshd.*emucat' || true");
    } catch {
      // The container may be gone, or restarting.
    }
  }

  killSessions(): void {
    try {
      this.exec("pkill -KILL -f 'sshd.*emucat' || true");
    } catch {
      // A session may have just ended by itself.
    }
  }

  /** Everything stored, relative to the root. */
  files(): string[] {
    const listing = this.exec('cd /srv/sftp/repo && find . -type f | sort');
    return listing === '' ? [] : listing.split('\n').map((line) => line.replace(/^\.\//, ''));
  }
}

/** Everything under a directory, including when and what, for proving that nothing changed. */
async function fingerprint(root: string): Promise<string[]> {
  const entries: string[] = [];
  for (const name of (await readdir(root, { recursive: true })).sort()) {
    const path = join(root, String(name));
    const info = await stat(path);
    const contents = info.isFile()
      ? createHash('sha256')
          .update(await readFile(path))
          .digest('hex')
      : '';
    entries.push(`${String(name)}|${info.size}|${info.mtimeMs}|${contents}`);
  }
  return entries;
}

/** A TAR header as GNU tar writes one: ustar, octal fields, and the checksum computed last. */
function tarHeader(name: string, size: number): Buffer {
  const block = Buffer.alloc(512);
  block.write(name, 0, 'utf8');
  block.write('0000644\0', 100);
  block.write('0000000\0', 108);
  block.write('0000000\0', 116);
  block.write(`${size.toString(8).padStart(11, '0')}\0`, 124);
  block.write('14725237021\0', 136);
  block.write('        ', 148);
  block[156] = 0x30;
  block.write('ustar\0', 257);
  block.write('00', 263);
  let sum = 0;
  for (const byte of block) sum += byte;
  block.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
  return block;
}

/** An OVA as VirtualBox exports one: descriptor first, a disk of random bytes, and a SHA-256 manifest. */
function makeOva(name: string, megabytes: number): Buffer {
  const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
  const disk = randomBytes(megabytes * 1024 * 1024);
  const diskName = `${name}-disk001.vmdk`;
  const descriptor = Buffer.from(
    `<?xml version="1.0"?>\n<Envelope ovf:version="1.0" xmlns="http://schemas.dmtf.org/ovf/envelope/1" xmlns:ovf="http://schemas.dmtf.org/ovf/envelope/1" xmlns:vbox="http://www.virtualbox.org/ovf/machine"><References><File ovf:id="file1" ovf:href="${diskName}"/></References><VirtualSystem ovf:id="${name}"><Info>A virtual machine</Info><vbox:Machine ovf:required="false" version="1.19-windows" uuid="{${randomUUID()}}" name="${name}"/></VirtualSystem></Envelope>\n`,
  );
  const manifest = Buffer.from(
    `SHA256(${name}.ovf)= ${sha256(descriptor)}\nSHA256(${diskName})= ${sha256(disk)}\n`,
  );
  const parts: Buffer[] = [];
  for (const [entry, data] of [
    [`${name}.ovf`, descriptor],
    [diskName, disk],
    [`${name}.mf`, manifest],
  ] as const) {
    parts.push(
      tarHeader(entry, data.length),
      data,
      Buffer.alloc((512 - (data.length % 512)) % 512),
    );
  }
  parts.push(Buffer.alloc(1024));
  return Buffer.concat(parts);
}

describe.runIf(process.platform === 'win32')('registration with nothing simulated', () => {
  let context: BrowserTestContext;
  let server: FastifyInstance;
  let admin: TestClient;
  let port: number;
  let directory: string;
  let configPath: string;
  let box86: string;
  let qemu: string;
  let sftp: SftpServer;
  let hostKey: string;
  let otherHostKey: string;
  let repositoryId: string;
  let agentId: string;
  let agentSftpPort: number;
  const outsideLan = process.env.EMUCAT_R1_RELAY === '1';
  const running: ChildProcess[] = [];
  const allOutput: string[] = [];
  const apiSockets: Socket[] = [];

  function trackSockets(instance: FastifyInstance): void {
    instance.server.on('connection', (socket: Socket) => apiSockets.push(socket));
  }

  function startAgent(...args: string[]) {
    const child = spawn(AGENT_BINARY, [...args, '--config', configPath, '--log-level', 'debug'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    const collect = (chunk: Buffer) => {
      output += String(chunk);
      allOutput.push(String(chunk));
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    const exited = new Promise<number | null>((done) => child.on('exit', (code) => done(code)));
    running.push(child);
    return { child, output: () => output, exited };
  }

  let daemon: ReturnType<typeof startAgent>;

  async function isOnline(): Promise<boolean> {
    const response = await admin.get(`/admin/agents/${agentId}`);
    return response.json<{ online: boolean }>().online;
  }

  /** Stops the agent as a crash would, with no chance to clean anything up. */
  async function killAgent(): Promise<void> {
    daemon.child.kill('SIGKILL');
    await daemon.exited;
  }

  async function startDaemon(): Promise<void> {
    daemon = startAgent('run');
    await waitFor(isOnline, 'the agent to be online', 30_000);
    // The server knows it can register once it has handled the agent's sync.
    await new Promise((done) => setTimeout(done, 300));
  }

  async function startServer(): Promise<void> {
    server = await context.buildAnother();
    trackSockets(server);
    await server.listen({ host: '127.0.0.1', port });
    const moved = new TestClient(server);
    moved.cookie = admin.cookie;
    moved.csrfToken = admin.csrfToken;
    admin = moved;
  }

  function writeConfig(managed = false): Promise<void> {
    const executable = join(directory, 'emulator.exe');
    return writeFile(
      configPath,
      [
        '[server]',
        `api_url = ${JSON.stringify(`http://127.0.0.1:${port}`)}`,
        '[agent]',
        'name = "E2E registrar"',
        '[emulators.86box]',
        `base_path = ${JSON.stringify(box86)}`,
        managed ? 'mode = "managed"' : `executable = ${JSON.stringify(executable)}`,
        '[emulators.qemu]',
        `base_path = ${JSON.stringify(qemu)}`,
        `executable = ${JSON.stringify(executable)}`,
        '[state]',
        `dir = ${JSON.stringify(join(directory, 'state'))}`,
        '[storage]',
        `staging_dir = ${JSON.stringify(join(directory, 'staging'))}`,
        `[repositories."${repositoryId}"]`,
        'kind = "sftp"',
        'host = "127.0.0.1"',
        `port = ${agentSftpPort}`,
        'username = "emucat"',
        'remote_root = "/repo"',
        `private_key_path = ${JSON.stringify(join(directory, 'keys', 'client'))}`,
        `host_key_fingerprints = [${JSON.stringify(fingerprintOf(hostKey))}]`,
        'connect_timeout_seconds = 10',
        'transfer_timeout_seconds = 15',
        'connect_retries = 1',
        'upload_attempts = 2',
        '',
      ].join('\n'),
    );
  }

  /** A QEMU VM with random, incompressible contents, so that its size is really transferred. */
  async function makeQemuVm(name: string, megabytes: number): Promise<string> {
    const root = join(qemu, name);
    await mkdir(join(root, 'nvram', 'empty'), { recursive: true });
    await writeFile(join(root, 'run.bat'), '@echo this must never be run\r\n');
    await writeFile(join(root, 'nvram', 'state.bin'), randomBytes(1024));
    const chunk = randomBytes(1024 * 1024);
    const disk = Buffer.alloc(megabytes * 1024 * 1024);
    for (let offset = 0; offset < disk.length; offset += chunk.length) {
      chunk.copy(disk, offset);
      disk.writeUInt32LE(offset, offset);
    }
    await writeFile(join(root, 'disk.qcow2'), disk);
    return root;
  }

  async function discover(vmName: string) {
    const started = await admin.request({
      method: 'POST',
      url: `/admin/agents/${agentId}/discovery`,
    });
    expect(started.statusCode, started.body).toBe(202);
    const { id } = discoveryOperationSchema.parse(started.json());
    const operation = await waitFor(async () => {
      const state = discoveryStateResponseSchema.parse(
        (await admin.get(`/admin/agents/${agentId}/discovery`)).json(),
      );
      return state.operation?.id === id && state.operation.status === 'completed'
        ? state.operation
        : null;
    }, 'the scan');
    expect(operation.vms.map((vm) => vm.vmName)).toContain(vmName);
    return operation;
  }

  async function register(
    vmName: string,
    emulatorType: 'qemu' | '86box',
    mode: 'copy' | 'transfer',
    emulatorPackageId?: string,
  ): Promise<RegistrationOperation> {
    const discovery = await discover(vmName);
    const response = await admin.request({
      method: 'POST',
      url: '/admin/registrations',
      payload: {
        agentId,
        repositoryId,
        emulatorType,
        vmName,
        mode,
        discoveryOperationId: discovery.id,
        ...(emulatorPackageId ? { emulatorPackageId } : {}),
        ...(mode === 'transfer' ? { confirmDestructive: true } : {}),
      },
    });
    expect(response.statusCode, response.body).toBe(202);
    return registrationOperationSchema.parse(response.json());
  }

  async function read(operationId: string): Promise<RegistrationOperation> {
    const response = await admin.get(`/admin/registrations/${operationId}`);
    return registrationOperationSchema.parse(response.json());
  }

  async function until(
    operationId: string,
    check: (operation: RegistrationOperation) => boolean,
    what: string,
    timeoutMs = 120_000,
  ): Promise<RegistrationOperation> {
    // What was seen, so that a wait that cannot succeed any more says what happened instead.
    const seen: string[] = [];
    const label = (operation: RegistrationOperation) =>
      `${operation.state}${operation.progress.doneBytes === null ? '' : ` ${operation.progress.doneBytes}/${operation.progress.totalBytes}`}`;
    try {
      return await waitFor(
        async () => {
          const operation = await read(operationId);
          const now = label(operation);
          if (seen.at(-1) !== now) seen.push(now);
          if (check(operation)) return operation;
          if (isRegistrationTerminal(operation.state)) {
            throw new Error(
              `The operation ended before ${what}: ${JSON.stringify(operation.error)}. Seen: ${seen.join(' → ')}`,
            );
          }
          return null;
        },
        what,
        timeoutMs,
      );
    } catch (error) {
      if ((error as Error).message.startsWith('Timed out')) {
        throw new Error(`${(error as Error).message}. Seen: ${seen.join(' → ')}`, { cause: error });
      }
      throw error;
    }
  }

  const finished = (operationId: string) =>
    until(
      operationId,
      (operation) =>
        ['succeeded', 'failed', 'cancelled', 'partial_success'].includes(operation.state),
      'the operation to finish',
    );

  async function expectPublicationLabel(
    operationId: string | null,
    kind: 'snapshot' | 'remaster' | 'apply',
  ) {
    expect(operationId).not.toBeNull();
    const challenge = await waitFor(async () => {
      const response = await admin.get('/admin/86box-media-confirmations');
      return mediaConfirmationsSchema
        .parse(response.json())
        .find((item) => item.operationId === operationId);
    }, `the blocked ${kind} media dialog`);
    expect(challenge).toMatchObject({ operation: 'publish', publication: kind, blocking: true });
  }

  /** Waits for the upload `held` (from `sftp.holdUploads()`) to be held, and reported as under way. */
  const uploading = async (operationId: string, held: Promise<void>) => {
    await held;
    return until(
      operationId,
      (operation) => operation.state === 'uploading' && (operation.progress.doneBytes ?? 0) > 0,
      'the upload to be under way',
    );
  };

  async function mastersOf(vmName: string): Promise<RowDataPacket[]> {
    const [rows] = await context.pool.execute<RowDataPacket[]>(
      "SELECT * FROM vm_versions WHERE vm_name = ? AND kind = 'master'",
      [vmName],
    );
    return rows;
  }

  beforeAll(async () => {
    if (!existsSync(AGENT_BINARY)) throw new Error(`Build the agent first: ${AGENT_BINARY}`);
    docker('build', '-q', '-t', IMAGE, IMAGE_CONTEXT);

    directory = await mkdtemp(join(tmpdir(), 'emucat-e2e-registration-'));
    box86 = join(directory, 'box86');
    qemu = join(directory, 'qemu');
    await mkdir(box86);
    await mkdir(qemu);
    await writeFile(join(directory, 'emulator.exe'), '');
    await mkdir(join(directory, 'keys'));
    const clientKey = join(directory, 'keys', 'client');
    hostKey = join(directory, 'keys', 'host');
    otherHostKey = join(directory, 'keys', 'other-host');
    generateKey(clientKey);
    generateKey(hostKey);
    generateKey(otherHostKey);
    sftp = new SftpServer(clientKey, hostKey);
    await sftp.start();
    agentSftpPort = sftp.port;
    if (outsideLan) {
      const closed = createServer().listen(0, '127.0.0.1');
      await new Promise<void>((done) => closed.once('listening', done));
      agentSftpPort = (closed.address() as AddressInfo).port;
      await new Promise<void>((done, fail) =>
        closed.close((error) => (error ? fail(error) : done())),
      );
    }
    const knownHosts = join(directory, 'keys', 'known_hosts');
    const hostPublic = (await readFile(`${hostKey}.pub`, 'utf8'))
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .join(' ');
    await writeFile(knownHosts, `[127.0.0.1]:${sftp.port} ${hostPublic}\n`);

    context = await startBrowserApp({
      pairingRateLimits: GENEROUS_RATE_LIMITS,
      emulatorLibraryEnabled: true,
      repositoryAccess: new SshRepositoryAccess({
        privateKeyPath: clientKey,
        knownHostsPath: knownHosts,
        passphraseFile: undefined,
        connectTimeoutMs: 5000,
        requestTimeoutMs: 20_000,
      }),
    });
    admin = await signedInAdmin(context);
    server = context.app;
    trackSockets(server);
    await server.listen({ host: '127.0.0.1', port: 0 });
    port = (server.server.address() as AddressInfo).port;

    const created = await admin.request({
      method: 'POST',
      url: '/admin/repositories',
      payload: {
        name: 'E2E repository',
        host: '127.0.0.1',
        port: agentSftpPort,
        username: 'emucat',
        remoteRoot: '/repo',
        ...(outsideLan ? { serverHost: '127.0.0.1', serverPort: sftp.port } : {}),
      },
    });
    expect(created.statusCode, created.body).toBe(201);
    repositoryId = repositorySummarySchema.parse(created.json()).id;

    configPath = join(directory, 'agent.toml');
    await writeConfig();

    const pairing = startAgent('pair');
    const code = await waitFor(
      () => /Pairing code: (\S+)/.exec(pairing.output())?.[1],
      'the agent to print its code',
    );
    const lookup = await admin.request({
      method: 'POST',
      url: '/admin/agent-pairing/lookup',
      payload: { code },
    });
    const review = pairingRequestReviewSchema.parse(lookup.json());
    const decided = await admin.request({
      method: 'POST',
      url: `/admin/agent-pairing/requests/${review.id}/approve`,
      payload: { code },
    });
    expect(decided.statusCode).toBe(200);
    expect(await pairing.exited).toBe(0);
    agentId = /Paired as agent (\S+)\./.exec(pairing.output())?.[1] as string;

    await startDaemon();
  }, LONG);

  afterEach(() => sftp?.releaseUploads());

  afterAll(async () => {
    for (const child of running) child.kill('SIGKILL');
    sftp?.stop();
    await context?.close();
    if (directory) {
      await new Promise((done) => setTimeout(done, 500));
      await rm(directory, { recursive: true, force: true });
    }
  }, LONG);

  const packageOps = '/admin/emulator-package-operations';

  async function cloneToPackageFromBrowser(
    sourceName: string,
    targetId: string,
    cloneName: string,
  ) {
    const web = resolve(import.meta.dirname, '../../web');
    const vite = spawn(
      process.execPath,
      [join(web, 'node_modules', 'vite', 'bin', 'vite.js'), '--host', '127.0.0.1', '--port', '0'],
      {
        cwd: web,
        env: { ...process.env, NO_COLOR: '1', VITE_API_PROXY_TARGET: `http://127.0.0.1:${port}` },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let output = '';
    vite.stdout.on('data', (data) => (output += String(data)));
    vite.stderr.on('data', (data) => (output += String(data)));
    try {
      const url = await waitFor(
        () => /Local:\s+(http:\/\/127\.0\.0\.1:\d+)/.exec(output)?.[1],
        'Vite for cross-package cloning',
        30_000,
      );
      const browser = process.env.EMUCAT_BROWSER_PATH
        ? await chromium.launch({ executablePath: process.env.EMUCAT_BROWSER_PATH })
        : await chromium
            .launch({ channel: 'msedge' })
            .catch(() => chromium.launch({ channel: 'chrome' }));
      try {
        const page = await browser.newPage();
        const vm = adminVmRoute({ emulatorType: '86box', vmName: sourceName });
        await page.goto(`${url}${vm}/versions`);
        await page.getByLabel('Username').fill('admin');
        await page.getByLabel('Password').fill(ADMIN_PASSWORD);
        await page.getByRole('button', { name: 'Sign in' }).click();
        await page.getByRole('button', { name: 'Clone Master to an emulator version' }).click();
        const dialog = page.getByRole('dialog', { name: 'Clone to Emulator Version' });
        await dialog
          .getByRole('combobox', { name: 'Target emulator package' })
          .selectOption(targetId);
        await dialog.getByRole('textbox', { name: 'New VM name' }).fill(cloneName);
        const response = page.waitForResponse(
          (res) => res.request().method() === 'POST' && res.url().endsWith('/clone'),
        );
        await dialog.getByRole('button', { name: 'Clone to Emulator Version' }).click();
        const submitted = await response;
        expect(submitted.status(), await submitted.text()).toBe(202);
        return registrationOperationSchema.parse(await submitted.json());
      } finally {
        await browser.close();
      }
    } finally {
      vite.kill();
    }
  }

  it.runIf(
    Boolean(
      process.env.EMUCAT_C1B_REAL_SOURCE &&
      process.env.EMUCAT_C1D_TARGET_SOURCE &&
      process.env.EMUCAT_C1C_DOS_TEMPLATE,
    ),
  )(
    'C1d clones a 4.2.1 VM to another real 86Box package and starts the independent clone',
    async () => {
      const originalPackage = process.env.EMUCAT_C1B_REAL_SOURCE!;
      const targetPackage = process.env.EMUCAT_C1D_TARGET_SOURCE!;
      const orphanBaseline = process.env.EMUCAT_C1D_ORPHAN_BASELINE === '1';
      const orphanRecovery = process.env.EMUCAT_C1D_ORPHAN_RECOVERY === '1';
      const originalFingerprint = await fingerprint(originalPackage);
      const targetFingerprint = await fingerprint(targetPackage);
      const source = await inspectPackageSource(originalPackage);
      const target = await inspectPackageSource(targetPackage);
      expect(target.packageId).not.toBe(source.packageId);
      expect(source.manifest.emulatorVersion).toBe('4.2.1');
      expect(target.manifest.emulatorVersion).not.toBe(source.manifest.emulatorVersion);
      for (const [root, inspected] of [
        [originalPackage, source],
        [targetPackage, target],
      ] as const) {
        const operation = await authorizePackage('import');
        const upload = registerPackage(root, operation.id, inspected.packageId);
        expect(await upload.exited, upload.output().slice(-3000)).toBe(0);
      }
      await killAgent();
      await writeConfig(true);
      await startDaemon();

      const sourceName = 'C1d Original';
      const cloneName = 'C1d Version Clone';
      const template = process.env.EMUCAT_C1C_DOS_TEMPLATE!;
      const templateFingerprint = await fingerprint(template);
      expect(await dosBootReceipt(join(template, 'dos.img'))).toBeNull();
      await cp(template, join(box86, sourceName), { recursive: true, dereference: false });
      const sourceRegistration = await register(sourceName, '86box', 'copy', source.packageId);
      const registration = await finished(sourceRegistration.id);
      expect(registration.state).toBe('succeeded');
      const before = await fingerprint(join(box86, sourceName));
      const clonePath = `/admin/vms/86box/${encodeURIComponent(cloneName)}`;
      const sourcePath = `/admin/vms/86box/${encodeURIComponent(sourceName)}`;
      const sourceLaunchOptions = async () => {
        const reply = await admin.get(`${sourcePath}/execution-options`);
        expect(reply.statusCode, reply.body).toBe(200);
        return executionOptionsResponseSchema
          .parse(reply.json())
          .agents.find((option) => option.agentId === agentId)?.launch;
      };
      const library = join(directory, 'state', 'emulator-packages', '86box');
      const installedPackage = join(library, target.packageId);
      if (process.env.EMUCAT_C1DR1_MIGRATION === '1') {
        const requireGuestBoot = process.env.EMUCAT_C1ER1_CACHE_ONLY !== '1';
        const gallery = await insertMedia(
          context,
          { emulatorType: '86box', vmName: sourceName },
          { isMain: true },
        );
        const metadata = async () => {
          const [rows] = await context.pool.execute<RowDataPacket[]>(
            `SELECT vm.vm_name, vm.display_name, vm.description, vm.visibility, vm.registered_by_user_id,
                    vm.created_at, media.id, media.is_main, media.jpeg_key
             FROM virtual_machines vm JOIN vm_media media
                ON media.emulator_type = vm.emulator_type AND media.vm_name = vm.vm_name
             WHERE vm.emulator_type = '86box' AND vm.vm_name = ?`,
            [sourceName],
          );
          return rows;
        };
        const originalMetadata = await metadata();
        expect(originalMetadata).toHaveLength(1);
        expect(originalMetadata[0]?.id).toBe(gallery.id);
        const snapshotResponse = await admin.request({
          method: 'POST',
          url: `${sourcePath}/snapshots`,
          payload: { agentId, parentVersionId: registration.versionId, requestId: randomUUID() },
        });
        expect(snapshotResponse.statusCode, snapshotResponse.body).toBe(202);
        const snapshot = await finished(
          registrationOperationSchema.parse(snapshotResponse.json()).id,
        );
        expect(snapshot.state, JSON.stringify(snapshot.error)).toBe('succeeded');
        const cachePath = ({ versionId, archive }: RegistrationOperation) => {
          if (!archive) throw new Error('Expected a verified archive identity');
          return join(directory, 'state', 'archive-cache', `${versionId}-${archive.sha256}.zip`);
        };
        const snapshotCache = cachePath(snapshot);
        const masterCache = cachePath(registration);
        const beforeArchive = sftp.exec(`sha256sum '/srv/sftp/repo/${registration.archiveKey}'`);
        const beforeSnapshot = sftp.exec(`sha256sum '/srv/sftp/repo/${snapshot.archiveKey}'`);
        const vmState = async () => {
          const [rows] = await context.pool.execute<RowDataPacket[]>(
            `SELECT vm.emulator_package_id, vm.local_restore_generation, v.id AS master_id
             FROM virtual_machines vm JOIN vm_versions v
               ON v.emulator_type = vm.emulator_type AND v.vm_name = vm.vm_name AND v.master_marker = 1
             WHERE vm.emulator_type = '86box' AND vm.vm_name = ?`,
            [sourceName],
          );
          return rows[0];
        };
        const stoppedTest = async (
          versionId: string,
          targetPackageId: string,
          checkGuestBoot = true,
          normal = false,
        ) => {
          const created = await admin.request({
            method: 'POST',
            url: `${sourcePath}/${normal ? 'workspaces' : 'dry-runs'}`,
            payload: {
              agentId,
              versionId,
              requestId: randomUUID(),
              ...(normal ? { mode: 'remote_volatile' } : { targetPackageId }),
            },
          });
          expect(created.statusCode, created.body).toBe(202);
          const { id } = remoteSessionSchema.parse(created.json());
          const read = async () =>
            remoteSessionSchema.parse((await admin.get(`/admin/workspaces/${id}`)).json());
          const session = await waitFor(
            async () => {
              const state = await read();
              if (state.state === 'failed' || state.session?.state === 'failed')
                throw new Error(JSON.stringify(state.session?.error ?? state.error));
              return state.session?.state === 'running' ? state.session : null;
            },
            'the migration Dry Run window',
            120_000,
          );
          expect(session.emulatorPackageId).toBe(targetPackageId);
          expect(session.dryRun).toBe(normal ? undefined : true);
          const path = join(directory, 'state', 'workspaces', id, sourceName);
          try {
            if (checkGuestBoot && requireGuestBoot) {
              expect(
                await waitFor(
                  () => dosBootReceipt(join(path, 'dos.img')),
                  'the migration test guest receipt',
                  45_000,
                ),
              ).toMatch(/DOS.*Version/i);
            }
          } finally {
            const stop = await admin.request({
              method: 'POST',
              url: `/admin/sessions/${session.id}/stop`,
              payload: { force: true, confirmVmName: sourceName },
            });
            expect(stop.statusCode, stop.body).toBe(202);
          }
          await waitFor(
            async () => (await read()).state === (normal ? 'discarded' : 'held'),
            normal ? 'normal run cleanup' : 'the stopped migration Dry Run',
          );
          const submit = (action: 'change' | 'apply', requestId: string) =>
            admin.request({
              method: 'POST',
              url: `/admin/workspaces/${id}/migrate-emulator-version`,
              payload: { action, requestId },
            });
          return { read, submit, path };
        };
        const verifyArchives = () => {
          expect(sftp.exec(`sha256sum '/srv/sftp/repo/${registration.archiveKey}'`)).toBe(
            beforeArchive,
          );
          expect(sftp.exec(`sha256sum '/srv/sftp/repo/${snapshot.archiveKey}'`)).toBe(
            beforeSnapshot,
          );
        };
        const historyTest = await stoppedTest(snapshot.versionId, target.packageId);
        const snapshotCacheBefore = await readFile(snapshotCache);
        expect((await historyTest.read()).dryRun).toMatchObject({
          migrationAvailable: true,
          applyAvailable: false,
        });
        const heldOptions = executionOptionsResponseSchema
          .parse((await admin.get(`${sourcePath}/execution-options`)).json())
          .agents.find((option) => option.agentId === agentId);
        expect(heldOptions).toMatchObject({
          activeWorkspaceId: (await historyTest.read()).id,
          remote: { remote_volatile: { eligible: false, reason: 'remote_session_pending' } },
          launch: { eligible: true },
        });
        const historicalApply = await historyTest.submit('apply', randomUUID());
        expect(historicalApply.statusCode, historicalApply.body).toBe(409);
        expect(historicalApply.body).toContain('dry_run_apply_requires_master');
        const changeId = randomUUID();
        const changed = await historyTest.submit('change', changeId);
        expect(changed.statusCode, changed.body).toBe(202);
        expect((await historyTest.submit('change', changeId)).statusCode).toBe(202);
        await waitFor(
          async () => (await historyTest.read()).state === 'discarded',
          'binding-only migration cleanup',
        );
        expect(await vmState()).toEqual({
          emulator_package_id: target.packageId,
          local_restore_generation: 0,
          master_id: registration.versionId,
        });
        verifyArchives();
        expect(await readFile(snapshotCache)).toEqual(snapshotCacheBefore);
        expect(await fingerprint(join(box86, sourceName))).toEqual(before);
        expect(await sourceLaunchOptions()).toEqual({
          eligible: true,
          reason: null,
          problem: null,
        });
        await stoppedTest(snapshot.versionId, target.packageId, true, true);

        // The version change is an explicit decision, not a claim that the old target booted this guest.
        const downgrade = await stoppedTest(snapshot.versionId, source.packageId, false);
        const changedBack = await downgrade.submit('change', randomUUID());
        expect(changedBack.statusCode, changedBack.body).toBe(202);
        await waitFor(
          async () => (await downgrade.read()).state === 'discarded',
          'downgrade cleanup',
        );
        expect(await vmState()).toEqual({
          emulator_package_id: source.packageId,
          local_restore_generation: 0,
          master_id: registration.versionId,
        });
        const masterTest = await stoppedTest(registration.versionId, target.packageId);
        expect(existsSync(masterCache)).toBe(true);
        expect((await masterTest.read()).dryRun).toMatchObject({
          migrationAvailable: true,
          applyAvailable: true,
        });
        const configuration = join(masterTest.path, '86box.cfg');
        const config = await readFile(configuration, 'utf8');
        const memory = /^mem_size\s*=\s*32768\s*$/m.test(config) ? '16384' : '32768';
        const edited = config.match(/^mem_size\s*=/m)
          ? config.replace(/^mem_size\s*=.*$/m, `mem_size = ${memory}`)
          : config.replace('[Machine]', `[Machine]\r\nmem_size = ${memory}`);
        expect(edited).not.toBe(config);
        await writeFile(configuration, edited);
        const testDisk = join(masterTest.path, 'dos.img');
        const previousBoot = requireGuestBoot
          ? await dosBootReceipt(testDisk, 'EMUVER  TXT', 'PREVVER TXT')
          : null;
        if (requireGuestBoot) {
          expect(previousBoot).toMatch(/DOS.*Version/i);
          expect(await dosBootReceipt(testDisk)).toBeNull();
        }

        const applyId = randomUUID();
        const stage = '/srv/sftp/repo/archives/.staging';
        const stageMode = sftp.exec(`stat -c %a ${stage}`);
        expect(stageMode).toMatch(/^[0-7]{3,4}$/);
        sftp.exec(`chmod a-w ${stage}`);
        try {
          const originalSend = AgentHub.prototype.sendToAgent;
          const pause = vi.spyOn(AgentHub.prototype, 'sendToAgent').mockImplementation(function (
            this: AgentHub,
            id,
            message,
          ) {
            if (id === agentId && message.type === 'server.clone_tested_request') return true;
            return originalSend.call(this, id, message);
          });
          try {
            const queued = await masterTest.submit('apply', applyId);
            expect(queued.statusCode, queued.body).toBe(202);
            expect((await masterTest.read()).state).toBe('publishing');
            const competitors = await Promise.all([
              admin.request({
                method: 'POST',
                url: '/admin/sessions',
                payload: {
                  agentId,
                  emulatorType: '86box',
                  vmName: sourceName,
                  mode: 'local',
                  requestId: randomUUID(),
                },
              }),
              admin.request({
                method: 'POST',
                url: `${sourcePath}/snapshots`,
                payload: { agentId, parentVersionId: snapshot.versionId, requestId: randomUUID() },
              }),
              masterTest.submit('change', randomUUID()),
            ]);
            for (const op of competitors) expect(op.statusCode, op.body).toBe(409);
          } finally {
            pause.mockRestore();
          }
          await killAgent();
          await waitFor(
            async () => !(await isOnline()),
            'migration Agent disconnect with a queued request',
          );
          await startDaemon();
          await waitFor(
            async () => (await masterTest.read()).state === 'publish_failed',
            'the failed staged migration',
          );
          expect((await vmState())?.master_id).toBe(registration.versionId);
          expect((await vmState())?.emulator_package_id).toBe(source.packageId);
          expect(await readFile(configuration, 'utf8')).toBe(edited);
        } finally {
          sftp.exec(`chmod ${stageMode} ${stage}`);
        }
        await killAgent();
        await waitFor(async () => !(await isOnline()), 'migration Agent disconnect');
        await startDaemon();
        expect((await masterTest.read()).dryRun?.migrationRequestId).toBe(applyId);
        const applied = await masterTest.submit('apply', applyId);
        expect(applied.statusCode, applied.body).toBe(202);
        const migrated = await waitFor(
          async () => {
            const workspace = await masterTest.read();
            if (workspace.state === 'publish_failed')
              throw new Error(JSON.stringify(workspace.error));
            return workspace.state === 'discarded' && workspace.dryRun?.migrated ? workspace : null;
          },
          'the staged master and package to commit together',
          90_000,
        );
        const newMaster = migrated.snapshotVersionId;
        expect(newMaster).toBeTruthy();
        expect(await vmState()).toEqual({
          emulator_package_id: target.packageId,
          local_restore_generation: 1,
          master_id: newMaster,
        });
        expect((await masterTest.submit('apply', applyId)).statusCode).toBe(202);
        verifyArchives();
        await waitFor(() => !existsSync(masterCache), 'retired master cache removal');
        expect(await readFile(snapshotCache)).toEqual(snapshotCacheBefore);
        expect(await metadata()).toEqual(originalMetadata);
        expect(await fingerprint(join(box86, sourceName))).toEqual(before);
        const versions = (await admin.get(`${sourcePath}/versions`)).json();
        expect(versions.rootVersionId).toBe(newMaster);
        expect(versions.versions.map((v: { id: string }) => v.id)).toEqual(
          expect.arrayContaining([snapshot.versionId, newMaster]),
        );
        const start = () =>
          admin.request({
            method: 'POST',
            url: '/admin/sessions',
            payload: {
              agentId,
              emulatorType: '86box',
              vmName: sourceName,
              mode: 'local',
              requestId: randomUUID(),
            },
          });
        const staleStart = await start();
        expect(staleStart.statusCode, staleStart.body).toBe(409);
        expect(staleStart.body).toContain('local_copy_stale');
        expect(await sourceLaunchOptions()).toMatchObject({
          eligible: false,
          problem: 'Sync this local copy before starting it after emulator migration.',
        });
        const staleSave = await admin.request({
          method: 'POST',
          url: `${sourcePath}/snapshots`,
          payload: { agentId, parentVersionId: snapshot.versionId, requestId: randomUUID() },
        });
        expect(staleSave.statusCode, staleSave.body).toBe(409);
        expect(staleSave.body).toContain('local_copy_stale');
        const syncing = await admin.request({
          method: 'POST',
          url: '/admin/restores',
          payload: {
            agentId,
            vmName: sourceName,
            emulatorType: '86box',
            versionId: newMaster,
            replace: { expectedVersionId: snapshot.versionId, discardLocalChanges: true },
          },
        });
        expect(syncing.statusCode, syncing.body).toBe(202);
        const syncId = restoreOperationSchema.parse(syncing.json()).id;
        await waitFor(
          async () => {
            const receipt = restoreOperationSchema.parse(
              (await admin.get(`/admin/restores/${syncId}`)).json(),
            );
            if (receipt.state === 'failed') throw new Error(JSON.stringify(receipt.error));
            return receipt.state === 'succeeded';
          },
          'explicit Sync of the persistent copy',
          90_000,
        );
        expect(await sourceLaunchOptions()).toEqual({
          eligible: true,
          reason: null,
          problem: null,
        });
        expect(await readFile(join(box86, sourceName, '86box.cfg'), 'utf8')).toMatch(
          new RegExp(`^mem_size = ${memory}`, 'm'),
        );
        const syncedDisk = join(box86, sourceName, 'dos.img');
        if (requireGuestBoot) {
          expect(await dosBootReceipt(syncedDisk, 'PREVVER TXT')).toBe(previousBoot);
          expect(await dosBootReceipt(syncedDisk)).toBeNull();
        }
        const launched = await start();
        expect(launched.statusCode, launched.body).toBe(202);
        const launchedId = vmSessionSchema.parse(launched.json()).id;
        const readLaunch = async () =>
          vmSessionSchema.parse((await admin.get(`/admin/sessions/${launchedId}`)).json());
        try {
          const running = await waitFor(
            async () => {
              const status = await readLaunch();
              if (status.state === 'failed') throw new Error(JSON.stringify(status.error));
              return status.state === 'running' ? status : null;
            },
            'the explicitly synced VM to start',
            120_000,
          );
          expect(running).toMatchObject({
            emulatorPackageId: target.packageId,
            versionId: newMaster,
          });
          if (requireGuestBoot) {
            expect(
              await waitFor(
                () => dosBootReceipt(syncedDisk),
                'a fresh boot from the migrated master',
                45_000,
              ),
            ).toMatch(/DOS.*Version/i);
          }
        } finally {
          const stop = await admin.request({
            method: 'POST',
            url: `/admin/sessions/${launchedId}/stop`,
            payload: { force: true, confirmVmName: sourceName },
          });
          expect(stop.statusCode, stop.body).toBe(202);
          await waitFor(
            async () => (await readLaunch()).state === 'stopped',
            'the migrated VM to stop before removing its test directory',
            30_000,
          );
        }
        return;
      }
      let sourceMediaId: string | null = null;
      const checkDryRun = async (
        installed: boolean,
        completion: 'discard' | 'original' | 'tested',
      ) => {
        const packageBefore = installed ? await fingerprint(installedPackage) : null;
        const reply = await admin.request({
          method: 'POST',
          url: `${sourcePath}/dry-runs`,
          payload: {
            agentId,
            versionId: registration.versionId,
            targetPackageId: target.packageId,
            requestId: randomUUID(),
          },
        });
        expect(reply.statusCode, reply.body).toBe(202);
        const requested = remoteSessionSchema.parse(reply.json());
        expect(requested.dryRun).toMatchObject({ targetPackageId: target.packageId });
        const status = async () =>
          remoteSessionSchema.parse((await admin.get(`/admin/workspaces/${requested.id}`)).json());
        const started = await waitFor(
          async () => {
            const current = await status();
            if (current.state === 'failed' || current.session?.state === 'failed')
              throw new Error(JSON.stringify(current.session?.error ?? current.error));
            return current.session?.state === 'running' ? current.session : null;
          },
          'the isolated 86Box window',
          120_000,
        );
        expect(started).toMatchObject({ dryRun: true, emulatorPackageId: target.packageId });
        expect(started.packagePlacement).toBe(installed ? 'reused' : 'temporary');
        if (installed) expect(started.packageTransport).toBeUndefined();
        else expect(started.packageTransport).toBe(outsideLan ? 'relay' : 'sftp');
        const expected = join(library, target.packageId, 'payload', '86Box.exe').toLowerCase();
        const image = execFileSync(
          'powershell.exe',
          ['-NoProfile', '-Command', `(Get-Process -Id ${started.pid}).Path`],
          { encoding: 'utf8' },
        )
          .trim()
          .toLowerCase();
        try {
          const [agentToken, emulatorToken] = executionTokens(daemon.child.pid!, started.pid!);
          expect(agentToken.slice(1)).toEqual([0, 0]);
          expect(emulatorToken).toEqual(agentToken);
          if (!installed) {
            const remove = await admin.request({
              method: 'POST',
              url: packageOps,
              payload: {
                kind: 'delete',
                packageId: target.packageId,
                agentId,
                requestId: randomUUID(),
              },
            });
            expect(remove.statusCode, remove.body).toBe(409);
            expect(remove.body).toContain('emulator_package_conflict');
          }
          if (installed) expect(image).toBe(expected);
          else
            expect(image).toMatch(
              /\\execution-packages\\[a-f0-9-]+\\package\\payload\\86box\.exe$/,
            );
          const testRoot = join(directory, 'state', 'workspaces', requested.id, sourceName);
          const disk = join(testRoot, 'dos.img');
          expect(
            await waitFor(() => dosBootReceipt(disk), 'isolated DOS guest receipt', 45_000),
          ).toMatch(/DOS.*Version/i);
          const normalSave = await admin.request({
            method: 'POST',
            url: `/admin/workspaces/${requested.id}/snapshot`,
            payload: {
              requestId: randomUUID(),
            },
          });
          expect(normalSave.statusCode, normalSave.body).toBe(409);
          await mkdir(join(testRoot, 'screenshots'), { recursive: true });
          await writeFile(
            join(testRoot, 'screenshots', 'c1d-test-only.png'),
            Buffer.from(
              'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==',
              'base64',
            ),
          );
          if (completion === 'discard') {
            await killAgent();
            await waitFor(async () => !(await isOnline()), 'the old Agent to disconnect');
            if (orphanBaseline || orphanRecovery) {
              if (started.pid === null || !started.processStartedAt) {
                throw new Error('Expected the Agent to report the exact test process identity');
              }
              execFileSync(
                'powershell.exe',
                [
                  '-NoProfile',
                  '-Command',
                  `$p = Get-Process -Id ([int]$env:EMUCAT_FIXTURE_PID)
                   $null = $p.Handle
                   $root = [IO.Path]::GetFullPath($env:EMUCAT_FIXTURE_AGENT_ROOT).TrimEnd('\\') + '\\'
                   $expected = [DateTimeOffset]::Parse($env:EMUCAT_FIXTURE_PROCESS_STARTED)
                   $actual = [DateTimeOffset]$p.StartTime
                   if (-not $p.Path -or -not $p.Path.StartsWith($root, [StringComparison]::OrdinalIgnoreCase) -or
                       $expected.ToUnixTimeMilliseconds() -ne $actual.ToUnixTimeMilliseconds()) { throw 'Test process identity changed' }
                   if (-not $p.CloseMainWindow()) { throw 'Cannot close the test VM window' }
                   if (-not $p.WaitForExit(20000)) { throw 'Test VM did not exit' }`,
                ],
                {
                  env: {
                    ...process.env,
                    EMUCAT_FIXTURE_PID: String(started.pid),
                    EMUCAT_FIXTURE_AGENT_ROOT: directory,
                    EMUCAT_FIXTURE_PROCESS_STARTED: started.processStartedAt,
                  },
                },
              );
              const journal = JSON.parse(
                await readFile(
                  join(directory, 'state', 'executions', `${started.id}.journal`),
                  'utf8',
                ),
              ) as { temporaryEmulator: { allocationId: string; jobId: string } };
              const allocation = join(
                directory,
                'state',
                'execution-packages',
                journal.temporaryEmulator.allocationId,
              );
              expect(existsSync(allocation)).toBe(true);
              if (orphanRecovery) {
                const receipt = join(
                  directory,
                  'state',
                  'executions',
                  `${journal.temporaryEmulator.jobId}.job-exited`,
                );
                await waitFor(() => existsSync(receipt), 'the Agent-independent exit receipt');
              }
              await startDaemon();
              const orphan = await waitFor(
                async () => {
                  const current = await status();
                  return (
                    orphanBaseline
                      ? current.session?.state === 'unknown'
                      : current.state === 'held' && current.session?.state === 'exited'
                  )
                    ? current
                    : null;
                },
                'the ended session after Agent restart',
                30_000,
              );
              expect(existsSync(testRoot)).toBe(true);
              if (orphanBaseline) {
                expect(orphan.session?.error?.code).toBe('process_state_unknown');
                expect(existsSync(allocation)).toBe(true);
                if (process.env.EMUCAT_C1D_ORPHAN_ABANDON === '1') {
                  const recover = await admin.request({
                    method: 'POST',
                    url: `/admin/sessions/${started.id}/recover`,
                    payload: {},
                  });
                  expect(recover.statusCode, recover.body).toBe(409);
                  expect(recover.json().error.code).toBe('agent_cannot_recover');
                  const abandon = () =>
                    admin.request({
                      method: 'POST',
                      url: `/admin/workspaces/${requested.id}/abandon-unverified-test`,
                      payload: {},
                    });
                  const abandoned = await abandon();
                  expect(abandoned.statusCode, abandoned.body).toBe(200);
                  expect(remoteSessionSchema.parse(abandoned.json()).abandonedAt).not.toBeNull();
                  expect(remoteSessionSchema.parse((await abandon()).json()).abandonedAt).toBe(
                    remoteSessionSchema.parse(abandoned.json()).abandonedAt,
                  );
                  const clone = await admin.request({
                    method: 'POST',
                    url: `/admin/workspaces/${requested.id}/clone-tested`,
                    payload: { requestId: randomUUID(), vmName: 'Abandoned Test Must Not Clone' },
                  });
                  expect(clone.statusCode, clone.body).toBe(409);
                  expect(clone.json().error.code).toBe('dry_run_abandoned');
                  expect((await status()).session?.state).toBe('unknown');
                  expect(existsSync(testRoot)).toBe(true);
                  expect(existsSync(allocation)).toBe(true);
                }
                console.info(
                  'C1d-DEF-01 reproduced: emulator exited offline in the same boot; session unknown, working copy and temporary package retained',
                );
                return;
              }
              await waitFor(() => !existsSync(allocation), 'temporary emulator package cleanup');
            } else {
              await startDaemon();
              await waitFor(
                async () => {
                  const state = (await status()).session;
                  return state?.state === 'running' && state.pid === started.pid;
                },
                'Dry Run to retain its original process after Agent restart',
                30_000,
              );
            }
          }
        } finally {
          if (
            ['requested', 'starting', 'running', 'stopping', 'unknown'].includes(
              (await status()).session?.state ?? '',
            )
          ) {
            const stop = await admin.request({
              method: 'POST',
              url: `/admin/sessions/${started.id}/stop`,
              payload: { force: true, confirmVmName: sourceName },
            });
            expect(stop.statusCode, stop.body).toBe(202);
          }
          if (!orphanBaseline) {
            await waitFor(
              async () => (await status()).state === 'held',
              'the Dry Run to await a decision',
              45_000,
            );
          }
        }
        const work = join(directory, 'state', 'workspaces', requested.id);
        expect(existsSync(work)).toBe(true);
        const newName = completion === 'original' ? 'C1d Original Promoted' : 'C1d Tested Promoted';
        const cfg = join(work, sourceName, '86box.cfg');
        let changedMemory = '32768';
        if (completion === 'discard') {
          const discard = await admin.request({
            method: 'POST',
            url: `/admin/workspaces/${requested.id}/discard`,
            payload: { confirmVmName: sourceName },
          });
          expect(discard.statusCode, discard.body).toBe(200);
        } else {
          const text = await readFile(cfg, 'utf8');
          if (/^mem_size\s*=\s*32768\s*$/m.test(text)) changedMemory = '16384';
          const updated = text.match(/^mem_size\s*=/m)
            ? text.replace(/^mem_size\s*=.*$/m, `mem_size = ${changedMemory}`)
            : text.replace('[Machine]', `[Machine]\r\nmem_size = ${changedMemory}`);
          expect(updated).not.toBe(text);
          await writeFile(cfg, updated);
          if (completion === 'original') {
            // Replace only this disposable repository object, without changing the catalog checksum.
            const key = `/srv/sftp/repo/${registration.archiveKey}`;
            expect(registration.archiveKey).toMatch(
              /^archives\/86box\/c1d original\/[0-9a-f-]{36}\.zip$/i,
            );
            sftp.exec(`cp '${key}' '${key}.c1d-canary'`);
            try {
              sftp.exec(`printf 'C1d replaced source archive' > '${key}'`);
              const stale = await admin.request({
                method: 'POST',
                url: `/admin/workspaces/${requested.id}/clone-original`,
                payload: { vmName: newName, requestId: randomUUID() },
              });
              expect(stale.statusCode, stale.body).toBe(202);
              const refused = await waitFor(
                async () => {
                  const state = await status();
                  return state.state === 'publish_failed' ? state : null;
                },
                'original clone to reject changed source bytes',
                45_000,
              );
              expect(refused.error?.code).toBe('source_archive_invalid');
              expect(existsSync(work)).toBe(true);
            } finally {
              sftp.exec(`mv '${key}.c1d-canary' '${key}'`);
            }
          }
          if (completion === 'tested') {
            const stage = '/srv/sftp/repo/archives/.staging';
            const mode = sftp.exec(`stat -c %a ${stage}`);
            expect(mode).toMatch(/^[0-7]{3,4}$/);
            sftp.exec(`chmod a-w ${stage}`);
            try {
              const failed = await admin.request({
                method: 'POST',
                url: `/admin/workspaces/${requested.id}/clone-tested`,
                payload: { vmName: newName, requestId: randomUUID() },
              });
              expect(failed.statusCode, failed.body).toBe(202);
              const attempt = await waitFor(
                async () => {
                  const state = await status();
                  return state.state === 'publish_failed' ? state.snapshot : null;
                },
                'a real repository publication failure to keep the test copy',
                65_000,
              );
              expect(attempt.state).toBe('failed');
              expect(attempt.error).not.toBeNull();
              const [rows] = await context.pool.execute<RowDataPacket[]>(
                'SELECT 1 FROM virtual_machines WHERE emulator_type = ? AND vm_name = ?',
                ['86box', newName],
              );
              expect(rows).toEqual([]);
            } finally {
              sftp.exec(`chmod ${mode} ${stage}`);
            }
            expect(existsSync(work)).toBe(true);
            await killAgent();
            await waitFor(
              async () => !(await isOnline()),
              'Agent disconnect with a pending test copy',
            );
            await startDaemon();
            expect((await status()).state).toBe('publish_failed');
            expect(await readFile(cfg, 'utf8')).toBe(updated);
          }
          const requestId = randomUUID();
          const originalSend = AgentHub.prototype.sendToAgent;
          let lostReceipt: string | undefined;
          let receiptReplayed = false;
          const spy =
            completion === 'tested'
              ? vi.spyOn(AgentHub.prototype, 'sendToAgent').mockImplementation(function (
                  this: AgentHub,
                  id,
                  message,
                ) {
                  if (
                    id === agentId &&
                    message.type === 'server.registration_ack' &&
                    'outcome' in message.payload &&
                    'operationId' in message.payload &&
                    message.payload.outcome === 'committed'
                  ) {
                    if (!lostReceipt) {
                      lostReceipt = message.payload.operationId;
                      return true;
                    }
                    if (lostReceipt === message.payload.operationId) receiptReplayed = true;
                  }
                  return originalSend.call(this, id, message);
                })
              : undefined;
          try {
            for (let i = 0; i < 2; i++) {
              const completed = await admin.request({
                method: 'POST',
                url: `/admin/workspaces/${requested.id}/clone-${completion}`,
                payload: { vmName: newName, requestId },
              });
              expect(completed.statusCode, completed.body).toBe(202);
            }
            if (spy) {
              await waitFor(
                () => receiptReplayed,
                'the Agent to reconcile the lost publication receipt',
                90_000,
              );
              expect((await status()).snapshotOperationId).toBe(lostReceipt);
            }
          } finally {
            spy?.mockRestore();
          }
        }
        await waitFor(
          async () => {
            const workspace = await status();
            if (workspace.state === 'publish_failed')
              throw new Error(JSON.stringify(workspace.error));
            return workspace.state === 'discarded';
          },
          'the test copy to be released after its decision',
          90_000,
        );
        if (completion !== 'discard') {
          const done = (await status()).snapshot!;
          expect(done).toMatchObject({
            state: 'succeeded',
            mode: 'clone',
            cloneSource: { versionId: registration.versionId },
          });
          const [inherited] = await context.pool.execute<RowDataPacket[]>(
            `SELECT child.id, child.is_main
             FROM vm_media child JOIN vm_media source ON child.jpeg_key = source.jpeg_key
             WHERE source.id = ? AND child.emulator_type = '86box' AND child.vm_name = ?`,
            [sourceMediaId, newName],
          );
          expect(inherited).toHaveLength(1);
          expect(inherited[0]).toMatchObject({ is_main: 1 });
          expect(inherited[0]?.id).not.toBe(sourceMediaId);
          const restore = await admin.request({
            method: 'POST',
            url: '/admin/restores',
            payload: { agentId, emulatorType: '86box', vmName: newName, versionId: done.versionId },
          });
          expect(restore.statusCode, restore.body).toBe(202);
          const restoreId = restoreOperationSchema.parse(restore.json()).id;
          await waitFor(
            async () => {
              const restored = restoreOperationSchema.parse(
                (await admin.get(`/admin/restores/${restoreId}`)).json(),
              );
              if (restored.state === 'failed') throw new Error(JSON.stringify(restored.error));
              return restored.state === 'succeeded';
            },
            'the promoted archive to restore',
            90_000,
          );
          const disk = await dosBootReceipt(join(box86, newName, 'dos.img'));
          const config = await readFile(join(box86, newName, '86box.cfg'), 'utf8');
          if (completion === 'tested') {
            expect(disk).toMatch(/DOS.*Version/i);
            expect(config).toMatch(new RegExp(`^mem_size = ${changedMemory}`, 'm'));
            const promotedDisk = join(box86, newName, 'dos.img');
            // Keep the persisted receipt and require the guest to write a second one on relaunch.
            expect(await dosBootReceipt(promotedDisk, 'EMUVER  TXT', 'PREVVER TXT')).toBe(disk);
            expect(await dosBootReceipt(promotedDisk)).toBeNull();
            const launch = await admin.request({
              method: 'POST',
              url: '/admin/sessions',
              payload: {
                agentId,
                emulatorType: '86box',
                vmName: newName,
                mode: 'local',
                requestId: randomUUID(),
              },
            });
            expect(launch.statusCode, launch.body).toBe(202);
            const { id } = vmSessionSchema.parse(launch.json());
            const readSession = async () =>
              vmSessionSchema.parse((await admin.get(`/admin/sessions/${id}`)).json());
            try {
              const running = await waitFor(
                async () => {
                  const state = await readSession();
                  if (state.state === 'failed') throw new Error(JSON.stringify(state.error));
                  return state.state === 'running' ? state : null;
                },
                'the promoted tested master to launch normally',
                60_000,
              );
              expect(running).toMatchObject({
                emulatorPackageId: target.packageId,
                packagePlacement: 'reused',
              });
              expect(running.dryRun).toBeUndefined();
              const [agentToken, emulatorToken] = executionTokens(daemon.child.pid!, running.pid!);
              expect(agentToken.slice(1)).toEqual([0, 0]);
              expect(emulatorToken).toEqual(agentToken);
              expect(
                await waitFor(
                  () => dosBootReceipt(promotedDisk),
                  'a fresh boot receipt from the promoted clone',
                  45_000,
                ),
              ).toMatch(/DOS.*Version/i);
              expect(await dosBootReceipt(promotedDisk, 'PREVVER TXT')).toBe(disk);
            } finally {
              if (
                ['starting', 'running', 'stopping', 'unknown'].includes((await readSession()).state)
              ) {
                const stop = await admin.request({
                  method: 'POST',
                  url: `/admin/sessions/${id}/stop`,
                  payload: { force: true, confirmVmName: newName },
                });
                expect(stop.statusCode, stop.body).toBe(202);
                await waitFor(
                  async () => (await readSession()).state === 'stopped',
                  'promoted clone to stop',
                  30_000,
                );
              }
            }
          } else {
            expect(disk).toBeNull();
            expect(config).not.toMatch(new RegExp(`^mem_size = ${changedMemory}`, 'm'));
          }
        }
        expect(existsSync(installedPackage)).toBe(installed);
        if (packageBefore) expect(await fingerprint(installedPackage)).toEqual(packageBefore);
        const [media] = await context.pool.execute<RowDataPacket[]>(
          'SELECT id FROM vm_media WHERE emulator_type = ? AND vm_name = ?',
          ['86box', sourceName],
        );
        expect(media).toEqual(sourceMediaId ? [{ id: sourceMediaId }] : []);
        expect(await fingerprint(join(box86, sourceName))).toEqual(before);
      };
      await checkDryRun(false, 'discard');
      if (orphanBaseline) return;
      sourceMediaId = (
        await insertMedia(context, { emulatorType: '86box', vmName: sourceName }, { isMain: true })
      ).id;
      const submitted = await cloneToPackageFromBrowser(sourceName, target.packageId, cloneName);
      expect(submitted.cloneSource?.versionId).toBe(registration.versionId);
      const clone = await finished(submitted.id);
      expect(clone).toMatchObject({ state: 'succeeded', performedBy: 'server' });
      const installed = join(library, target.packageId);
      expect(existsSync(installed)).toBe(false);
      const temporaryFor = async (sessionId: string) => {
        const record = JSON.parse(
          await readFile(join(directory, 'state', 'executions', `${sessionId}.journal`), 'utf8'),
        ) as { temporaryEmulator?: { allocationId: string } };
        const allocation = record.temporaryEmulator?.allocationId;
        if (!allocation || !/^[0-9a-f-]{36}$/.test(allocation))
          throw new Error('Expected a journal-owned temporary emulator allocation');
        return join(directory, 'state', 'execution-packages', allocation);
      };
      for (const [policy, persistentExists, mode] of [
        ['volatile', false, 'remote_volatile'],
        ['persistent', true, 'remote_volatile'],
        ['volatile', true, 'remote_snapshot'],
      ] as const) {
        const installedBefore =
          persistentExists && existsSync(installed) ? await fingerprint(installed) : null;
        const result = await admin.request({
          method: 'POST',
          url: `${clonePath}/workspaces`,
          payload: {
            agentId,
            versionId: clone.versionId,
            requestId: randomUUID(),
            mode,
            emulatorExecution: policy,
          },
        });
        expect(result.statusCode, result.body).toBe(202);
        const { id } = remoteSessionSchema.parse(result.json());
        const workspace = async () =>
          remoteSessionSchema.parse((await admin.get(`/admin/workspaces/${id}`)).json());
        let temporary: string | undefined;
        try {
          const started = await waitFor(
            async () => {
              const current = await workspace();
              if (current.session?.state === 'failed' || current.state === 'failed')
                throw new Error(JSON.stringify(current.session?.error ?? current.error));
              return current.session?.state === 'running' ? current.session : null;
            },
            'the version clone to present a managed window',
            120_000,
          );
          expect(started).toMatchObject({
            emulatorPackageId: target.packageId,
            versionId: clone.versionId,
          });
          const expectedRoot = policy === 'volatile' ? await temporaryFor(started.id) : undefined;
          temporary = expectedRoot;
          if (policy === 'volatile') expect(started.emulatorExecution).toBe('volatile');
          const image = execFileSync(
            'powershell.exe',
            ['-NoProfile', '-Command', `(Get-Process -Id ${started.pid}).Path`],
            { encoding: 'utf8' },
          ).trim();
          expect(image.toLowerCase()).toBe(
            join(
              expectedRoot ? join(expectedRoot, 'package') : installed,
              'payload',
              '86Box.exe',
            ).toLowerCase(),
          );
          const guestDisk = join(directory, 'state', 'workspaces', id, cloneName, 'dos.img');
          const receipt = await waitFor(
            async () => {
              const text = await dosBootReceipt(guestDisk);
              return text && /(?:MS-DOS|PC DOS|FreeDOS|DOS).*Version/i.test(text) ? text : null;
            },
            'the cloned DOS guest to write its own version receipt',
            45_000,
          );
          expect(receipt).toMatch(/DOS.*Version/i);
          if (!persistentExists) {
            await killAgent();
            await waitFor(async () => !(await isOnline()), 'the old Agent to disconnect');
            await startDaemon();
            await waitFor(
              async () => {
                const reattached = (await workspace()).session;
                return reattached?.state === 'running' && reattached.pid === started.pid;
              },
              'the restarted Agent to recover the same volatile 86Box process',
              20_000,
            );
            expect(existsSync(temporary!)).toBe(true);
          }
          console.info(
            `C1d version clone: source=${source.packageId}, target=${target.packageId}, policy=${policy}, ` +
              `managed process and guest version receipt verified (${receipt.trim()})`,
          );
        } finally {
          const session = (await workspace()).session;
          if (session && ['starting', 'running', 'stopping', 'unknown'].includes(session.state)) {
            const stopped = await admin.request({
              method: 'POST',
              url: `/admin/sessions/${session.id}/stop`,
              payload:
                mode === 'remote_snapshot'
                  ? { force: false }
                  : { force: true, confirmVmName: cloneName },
            });
            expect(stopped.statusCode, stopped.body).toBe(202);
          }
          await waitFor(
            async () => (await workspace()).state === 'discarded',
            'clone workspace cleanup',
            60_000,
          );
        }
        if (temporary) expect(existsSync(temporary)).toBe(false);
        if (mode === 'remote_snapshot') {
          expect((await workspace()).snapshot).toMatchObject({
            state: 'succeeded',
            parentVersionId: clone.versionId,
          });
        }
        expect(existsSync(installed)).toBe(persistentExists);
        if (installedBefore) expect(await fingerprint(installed)).toEqual(installedBefore);
      }
      const restored = await admin.request({
        method: 'POST',
        url: '/admin/restores',
        payload: { agentId, emulatorType: '86box', vmName: cloneName, versionId: clone.versionId },
      });
      expect(restored.statusCode, restored.body).toBe(202);
      const restoreId = restoreOperationSchema.parse(restored.json()).id;
      await waitFor(
        async () => {
          const result = restoreOperationSchema.parse(
            (await admin.get(`/admin/restores/${restoreId}`)).json(),
          );
          if (result.state === 'failed') throw new Error(JSON.stringify(result.error));
          return result.state === 'succeeded';
        },
        'the persistent VM restore',
        90_000,
      );
      const local = join(box86, cloneName, 'dos.img');
      expect(await dosBootReceipt(local)).toBeNull();
      for (const policy of ['volatile', 'persistent'] as const) {
        const reply = await admin.request({
          method: 'POST',
          url: '/admin/sessions',
          payload: {
            agentId,
            emulatorType: '86box',
            vmName: cloneName,
            mode: 'local',
            emulatorExecution: policy,
            requestId: randomUUID(),
          },
        });
        expect(reply.statusCode, reply.body).toBe(202);
        const { id } = vmSessionSchema.parse(reply.json());
        const read = async () =>
          vmSessionSchema.parse((await admin.get(`/admin/sessions/${id}`)).json());
        let tempPackage: string | undefined;
        try {
          const started = await waitFor(
            async () => {
              const current = await read();
              if (current.state === 'failed') throw new Error(JSON.stringify(current.error));
              return current.state === 'running' ? current : null;
            },
            'the persistent working copy to start',
            120_000,
          );
          if (policy === 'volatile') tempPackage = await temporaryFor(id);
          const image = execFileSync(
            'powershell.exe',
            ['-NoProfile', '-Command', `(Get-Process -Id ${started.pid}).Path`],
            { encoding: 'utf8' },
          ).trim();
          expect(image.toLowerCase()).toBe(
            join(
              tempPackage ? join(tempPackage, 'package') : installed,
              'payload',
              '86Box.exe',
            ).toLowerCase(),
          );
          expect(
            await waitFor(() => dosBootReceipt(local), 'persistent VM guest receipt', 45_000),
          ).toMatch(/DOS.*Version/i);
          if (policy === 'persistent') {
            await checkDryRun(true, 'original');
            expect((await read()).state).toBe('running');
          }
        } finally {
          const current = await read();
          if (['starting', 'running', 'stopping', 'unknown'].includes(current.state)) {
            const stopped = await admin.request({
              method: 'POST',
              url: `/admin/sessions/${id}/stop`,
              payload: { force: true, confirmVmName: cloneName },
            });
            expect(stopped.statusCode, stopped.body).toBe(202);
            await waitFor(
              async () => (await read()).state === 'stopped',
              'local session stop',
              30_000,
            );
          }
        }
        if (tempPackage) expect(existsSync(tempPackage)).toBe(false);
        expect(existsSync(installed)).toBe(true);
        expect(await dosBootReceipt(local)).toMatch(/DOS.*Version/i);
      }
      await checkDryRun(true, 'tested');
      expect(await fingerprint(join(box86, sourceName))).toEqual(before);
      expect(await fingerprint(template)).toEqual(templateFingerprint);
      expect(await fingerprint(originalPackage)).toEqual(originalFingerprint);
      expect(await fingerprint(targetPackage)).toEqual(targetFingerprint);
    },
    600_000,
  );

  it.runIf(
    Boolean(
      process.env.EMUCAT_C1C_DOS_TEMPLATE &&
      (process.env.EMUCAT_C1DR1_LAUNCH_BROWSER === '1'
        ? process.env.EMUCAT_C1D_TARGET_SOURCE
        : process.env.EMUCAT_C1B_REAL_SOURCE),
    ),
  )(
    'C1c boots two isolated guests using the exact same managed 86Box package',
    async () => {
      const browserLaunch = process.env.EMUCAT_C1DR1_LAUNCH_BROWSER === '1';
      const source = browserLaunch
        ? process.env.EMUCAT_C1D_TARGET_SOURCE!
        : process.env.EMUCAT_C1B_REAL_SOURCE!;
      const expectedId = browserLaunch
        ? '88aa0bc7f98d811132d8179a15330800013731a98bc16eb30fa3fd1e293b88a2'
        : '1d9ca3fc8167d21bcfe8ad102b754fa721482337608029120cdb579585c85857';
      const before = await fingerprint(source);
      const op = await authorizePackage('import');
      const packaged = registerPackage(source, op.id, expectedId);
      expect(await packaged.exited, packaged.output().slice(-3000)).toBe(0);
      await killAgent();
      await writeConfig(true);
      await startDaemon();
      const template = process.env.EMUCAT_C1C_DOS_TEMPLATE!;
      const names = ['C1c First Guest', 'C1c Second Guest'];
      const masterIds = new Map<string, string>();
      for (const name of names) {
        const vm = join(box86, name);
        await cp(template, vm, { recursive: true, dereference: false });
        expect(await dosBootReceipt(join(vm, 'dos.img'))).toBeNull();
        const restoreBeforeLaunch = name === names[1] && browserLaunch;
        const registration = await register(
          name,
          '86box',
          restoreBeforeLaunch ? 'transfer' : 'copy',
          expectedId,
        );
        expect((await finished(registration.id)).state).toBe('succeeded');
        if (restoreBeforeLaunch) {
          expect(existsSync(vm)).toBe(false);
          const beforeRestore = executionOptionsResponseSchema.parse(
            (
              await admin.get(`/admin/vms/86box/${encodeURIComponent(name)}/execution-options`)
            ).json(),
          );
          expect(
            beforeRestore.agents.find((option) => option.agentId === agentId)?.launch.reason,
          ).toBe('vm_not_on_agent');
          const restored = await admin.request({
            method: 'POST',
            url: '/admin/restores',
            payload: {
              agentId,
              emulatorType: '86box',
              vmName: name,
              versionId: registration.versionId,
            },
          });
          expect(restored.statusCode, restored.body).toBe(202);
          const { id } = restoreOperationSchema.parse(restored.json());
          await waitFor(
            async () => {
              const receipt = restoreOperationSchema.parse(
                (await admin.get(`/admin/restores/${id}`)).json(),
              );
              if (receipt.state === 'failed') throw new Error(JSON.stringify(receipt.error));
              return receipt.state === 'succeeded';
            },
            'the absent local copy to be restored',
            90_000,
          );
        }
        masterIds.set(name, registration.versionId);
        expect(
          (await admin.get(`/admin/managed-86box/vms/${encodeURIComponent(name)}`)).json(),
        ).toEqual({ packageId: expectedId });
      }
      const sessions: { id: string; name: string }[] = [];
      const library = join(directory, 'state', 'emulator-packages', '86box');
      const interrupted = join(library, '.preparing', 'install');
      await mkdir(interrupted, { recursive: true });
      await writeFile(join(interrupted, 'partial'), 'simulated interrupted extraction');
      await writeFile(join(library, '.preparing', 'archive.zip'), 'simulated interrupted download');
      async function readSession(id: string) {
        return vmSessionSchema.parse((await admin.get(`/admin/sessions/${id}`)).json());
      }
      async function start(name: string) {
        const response = await admin.request({
          method: 'POST',
          url: '/admin/sessions',
          payload: {
            agentId,
            emulatorType: '86box',
            vmName: name,
            mode: 'local',
            requestId: randomUUID(),
          },
        });
        expect(response.statusCode, response.body).toBe(202);
        const { id } = vmSessionSchema.parse(response.json());
        sessions.push({ id, name });
        return id;
      }
      async function startFromBrowser(name: string, foreground: boolean) {
        const web = resolve(import.meta.dirname, '../../web');
        const vite = spawn(
          process.execPath,
          [
            join(web, 'node_modules', 'vite', 'bin', 'vite.js'),
            '--host',
            '127.0.0.1',
            '--port',
            '0',
          ],
          {
            cwd: web,
            env: {
              ...process.env,
              NO_COLOR: '1',
              VITE_API_PROXY_TARGET: `http://127.0.0.1:${port}`,
            },
            stdio: ['ignore', 'pipe', 'pipe'],
          },
        );
        let output = '';
        vite.stdout.on('data', (data) => (output += String(data)));
        vite.stderr.on('data', (data) => (output += String(data)));
        try {
          const url = await waitFor(
            () => /Local:\s+(http:\/\/127\.0\.0\.1:\d+)/.exec(output)?.[1],
            'Vite',
            30_000,
          );
          const browser = process.env.EMUCAT_BROWSER_PATH
            ? await chromium.launch({
                executablePath: process.env.EMUCAT_BROWSER_PATH,
                headless: !foreground,
              })
            : await chromium
                .launch({ channel: 'msedge', headless: !foreground })
                .catch(() => chromium.launch({ channel: 'chrome', headless: !foreground }));
          try {
            const page = await browser.newPage();
            await page.goto(`${url}${adminVmRoute({ emulatorType: '86box', vmName: name })}/run`);
            await page.getByLabel('Username').fill('admin');
            await page.getByLabel('Password').fill(ADMIN_PASSWORD);
            await page.getByRole('button', { name: 'Sign in' }).click();
            const launch = page.getByRole('button', { name: 'Launch', exact: true });
            await launch.waitFor();
            await waitFor(
              () => launch.isEnabled(),
              `the browser to enable Launch for ${name}`,
              15_000,
            );
            const title = await page.title();
            expect(title).toContain(name);
            if (foreground) await page.bringToFront();
            const before = foreground ? foregroundWindow(title) : null;
            if (before) expect(before.title).toContain(title);
            const response = page.waitForResponse(
              (res) =>
                res.request().method() === 'POST' && res.url().endsWith('/api/v1/admin/sessions'),
            );
            await launch.click();
            const launched = await response;
            expect(launched.status()).toBe(202);
            const { id } = vmSessionSchema.parse(await launched.json());
            sessions.push({ id, name });
            if (!before) return;
            const session = await waitFor(
              async () => {
                const status = await readSession(id);
                if (status.state === 'failed') throw new Error(JSON.stringify(status.error));
                return status.state === 'running' ? status : null;
              },
              'managed 86Box startup from browser',
              120_000,
            );
            await waitFor(
              () => daemon.output().includes('VM foreground attempt finished'),
              'Agent foreground attempt',
              12_000,
            );
            const after = foregroundWindow();
            console.info(
              `Managed foreground: browser=${before.pid}/${before.window}, target=${session.pid}, actual=${after.pid}/${after.window}`,
            );
            expect(after.window).not.toBe(before.window);
            expect(after.pid).toBe(session.pid);
          } finally {
            await browser.close();
          }
        } finally {
          vite.kill();
        }
      }
      try {
        if (browserLaunch) {
          await killAgent();
          await waitFor(async () => !(await isOnline()), 'Agent disconnect before browser launch');
          await startDaemon();
        }
        const apiBefore = apiSockets.reduce((sum, socket) => sum + socket.bytesWritten, 0);
        for (const [index, name] of names.entries()) {
          if (index === 0 && process.env.EMUCAT_C1CR1_FOREGROUND === '1') {
            await startFromBrowser(name, true);
          } else if (browserLaunch) {
            await startFromBrowser(name, false);
          } else {
            await start(name);
          }
        }
        for (const { id } of sessions) {
          const session = await waitFor(
            async () => {
              const current = await readSession(id);
              if (current.state === 'failed') throw new Error(JSON.stringify(current.error));
              return current.state === 'running' ? current : null;
            },
            'managed 86Box window',
            120_000,
          );
          expect(session.emulatorPackageId).toBe(expectedId);
          const pid = session.pid!;
          const image = execFileSync(
            'powershell.exe',
            ['-NoProfile', '-Command', `(Get-Process -Id ${pid}).Path`],
            { encoding: 'utf8' },
          ).trim();
          expect(image.toLowerCase()).toBe(
            join(
              directory,
              'state',
              'emulator-packages',
              '86box',
              expectedId,
              'payload',
              '86Box.exe',
            ).toLowerCase(),
          );
          const modules = execFileSync(
            'powershell.exe',
            ['-NoProfile', '-Command', `(Get-Process -Id ${pid}).Modules.FileName`],
            { encoding: 'utf8' },
          )
            .trim()
            .toLowerCase();
          expect(modules).toContain(
            join(
              directory,
              'state',
              'emulator-packages',
              '86box',
              expectedId,
              'payload',
              'discord_game_sdk.dll',
            ).toLowerCase(),
          );
          expect(modules).not.toContain(source.toLowerCase());
        }
        if (browserLaunch) {
          const name = names[0]!;
          const busy = executionOptionsResponseSchema.parse(
            (
              await admin.get(`/admin/vms/86box/${encodeURIComponent(name)}/execution-options`)
            ).json(),
          );
          expect(busy.agents.find((option) => option.agentId === agentId)?.launch).toMatchObject({
            eligible: false,
            reason: 'session_active',
          });
          const duplicate = await admin.request({
            method: 'POST',
            url: '/admin/sessions',
            payload: {
              agentId,
              emulatorType: '86box',
              vmName: name,
              mode: 'local',
              requestId: randomUUID(),
            },
          });
          expect(duplicate.statusCode, duplicate.body).toBe(409);
          expect(duplicate.body).toContain('session_active');
        }
        for (const name of names) {
          const receipt = await waitFor(
            async () => {
              const text = await dosBootReceipt(join(box86, name, 'dos.img'));
              return text &&
                /(?:MS-DOS|PC DOS|FreeDOS|DOS).*(?:Version|ver|[345678]\.\d+)/i.test(text)
                ? text
                : null;
            },
            'the actual DOS shell to run VER and write its result',
            45_000,
          );
          expect(receipt).toMatch(/(?:MS-DOS|PC DOS|FreeDOS|DOS).*(?:Version|ver|[345678]\.\d+)/i);
        }
        const relayBytes =
          apiSockets.reduce((sum, socket) => sum + socket.bytesWritten, 0) - apiBefore;
        if (outsideLan) {
          expect(relayBytes).toBeGreaterThan(84_841_691);
          expect(relayBytes).toBeLessThan(84_841_691 + 1024 * 1024);
        } else expect(relayBytes).toBeLessThan(512 * 1024);
        expect(
          (await readdir(join(directory, 'state', 'emulator-packages', '86box'))).filter((entry) =>
            /^[0-9a-f]{64}$/.test(entry),
          ),
        ).toEqual([expectedId]);
      } finally {
        for (const { id, name } of sessions) {
          const current = await readSession(id);
          if (['starting', 'running', 'stopping'].includes(current.state)) {
            await admin.request({
              method: 'POST',
              url: `/admin/sessions/${id}/stop`,
              payload: { force: false },
            });
            await waitFor(
              async () =>
                !['starting', 'running', 'stopping'].includes((await readSession(id)).state),
              name,
              25_000,
            );
          }
        }
      }
      for (const name of names) {
        expect((await readdir(join(box86, name, 'nvr'))).length).toBeGreaterThan(0);
      }
      expect(existsSync(interrupted)).toBe(false);
      expect(existsSync(join(library, '.preparing', 'archive.zip'))).toBe(false);
      if (browserLaunch) return;
      {
        const name = names[0]!;
        const apiBefore = apiSockets.reduce((sum, socket) => sum + socket.bytesWritten, 0);
        const id = await start(name);
        try {
          await waitFor(
            async () => {
              const session = await readSession(id);
              if (session.state === 'failed') throw new Error(JSON.stringify(session.error));
              return session.state === 'running';
            },
            'DOS emulator window',
            120_000,
          );
          expect(
            apiSockets.reduce((sum, socket) => sum + socket.bytesWritten, 0) - apiBefore,
          ).toBeLessThan(512 * 1024);
        } finally {
          await admin.request({
            method: 'POST',
            url: `/admin/sessions/${id}/stop`,
            payload: { force: false },
          });
          await waitFor(
            async () =>
              !['starting', 'running', 'stopping'].includes((await readSession(id)).state),
            name,
            25_000,
          );
        }
      }
      const remoteName = names[0]!;
      const vmPath = `/admin/vms/86box/${encodeURIComponent(remoteName)}`;
      const master = masterIds.get(remoteName)!;
      const snapshot = await admin.request({
        method: 'POST',
        url: `${vmPath}/snapshots`,
        payload: {
          agentId,
          parentVersionId: master,
          requestId: randomUUID(),
        },
      });
      expect(snapshot.statusCode, snapshot.body).toBe(202);
      const snapshotResult = await finished(registrationOperationSchema.parse(snapshot.json()).id);
      expect(snapshotResult.state).toBe('succeeded');
      for (const [mode, versionId] of [
        ['remote_volatile', master],
        ['remote_snapshot', snapshotResult.versionId],
      ] as const) {
        const response = await admin.request({
          method: 'POST',
          url: `${vmPath}/workspaces`,
          payload: {
            agentId,
            versionId,
            requestId: randomUUID(),
            mode,
          },
        });
        expect(response.statusCode, response.body).toBe(202);
        const { id } = remoteSessionSchema.parse(response.json());
        const workspace = async () =>
          remoteSessionSchema.parse((await admin.get(`/admin/workspaces/${id}`)).json());
        const started = await waitFor(
          async () => {
            const current = await workspace();
            if (current.session?.state === 'failed' || current.state === 'failed')
              throw new Error(JSON.stringify(current.error ?? current.session?.error));
            return current.session?.state === 'running' ? current.session : null;
          },
          `managed ${mode} window`,
          120_000,
        );
        try {
          expect(started.emulatorPackageId).toBe(expectedId);
          expect(started.versionId).toBe(versionId);
        } finally {
          await admin.request({
            method: 'POST',
            url: `/admin/sessions/${started.id}/stop`,
            payload: { force: false },
          });
        }
        await waitFor(
          async () => (await workspace()).state === 'discarded',
          'existing remote workspace finalization',
          120_000,
        );
        if (mode === 'remote_snapshot') {
          const publication = (await workspace()).snapshot;
          expect(publication?.state).toBe('succeeded');
          expect(publication?.parentVersionId).toBe(versionId);
        }
      }
      const installedDll = join(library, expectedId, 'payload', 'discord_game_sdk.dll');
      await rm(installedDll);
      const repaired = await start(remoteName);
      try {
        await waitFor(
          async () => {
            const current = await readSession(repaired);
            if (current.state === 'failed') throw new Error(JSON.stringify(current.error));
            return current.state === 'running';
          },
          'managed restart after controlled repair',
          120_000,
        );
        expect(existsSync(installedDll)).toBe(true);
        expect(existsSync(join(library, `.damaged-${expectedId}`, 'emulator-package.json'))).toBe(
          true,
        );
      } finally {
        await admin.request({
          method: 'POST',
          url: `/admin/sessions/${repaired}/stop`,
          payload: { force: false },
        });
        await waitFor(
          async () =>
            !['starting', 'running', 'stopping'].includes((await readSession(repaired)).state),
          remoteName,
          25_000,
        );
      }
      expect(await fingerprint(source)).toEqual(before);
    },
    480_000,
  );

  it.runIf(Boolean(process.env.EMUCAT_C1D_TARGET_SOURCE))(
    'C1e boots the exact managed master from one Version History action',
    async () => {
      const source = process.env.EMUCAT_C1D_TARGET_SOURCE!;
      const packageId = '88aa0bc7f98d811132d8179a15330800013731a98bc16eb30fa3fd1e293b88a2';
      const authorize = await authorizePackage('import');
      const packaged = registerPackage(source, authorize.id, packageId);
      expect(await packaged.exited, packaged.output().slice(-3000)).toBe(0);
      await killAgent();
      await writeConfig(true);
      await startDaemon();

      const name = 'C1e Synthetic Boot';
      const root = join(box86, name);
      await mkdir(root, { recursive: true });
      // A boot sector with no operating-system data. It writes C1EBOOT! to sector two using BIOS INT 13h.
      const bootDisk = Buffer.alloc(360 * 1024);
      Buffer.from(
        'fa31c08ed0bc007c8ed88ec0fbbb007ec7074331c747024542c747044f4fc747065421b80103b9020031d2cd13ebfe',
        'hex',
      ).copy(bootDisk);
      bootDisk.writeUInt16LE(0xaa55, 510);
      await writeFile(join(root, 'boot.img'), bootDisk);
      await writeFile(
        join(root, '86box.cfg'),
        [
          '[Machine]',
          'machine = ibmpc82',
          'cpu_family = 8088',
          'cpu_speed = 4772728',
          'cpu_multi = 1',
          'mem_size = 640',
          '[Video]',
          'gfxcard = cga',
          '[Floppy and CD-ROM drives]',
          'fdd_01_type = 525_2dd',
          'fdd_01_fn = boot.img',
          'fdd_02_type = none',
          '',
        ].join('\n'),
      );
      const registered = await register(name, '86box', 'copy', packageId);
      const master = await finished(registered.id);
      expect(master.state).toBe('succeeded');
      const path = adminVmRoute({ emulatorType: '86box', vmName: name });
      const web = resolve(import.meta.dirname, '../../web');
      const vite = spawn(
        process.execPath,
        [join(web, 'node_modules', 'vite', 'bin', 'vite.js'), '--host', '127.0.0.1', '--port', '0'],
        {
          cwd: web,
          env: { ...process.env, NO_COLOR: '1', VITE_API_PROXY_TARGET: `http://127.0.0.1:${port}` },
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      );
      let output = '';
      vite.stdout.on('data', (data) => (output += String(data)));
      vite.stderr.on('data', (data) => (output += String(data)));
      let sessionId: string | undefined;
      try {
        const url = await waitFor(
          () => /Local:\s+(http:\/\/127\.0\.0\.1:\d+)/.exec(output)?.[1],
          'Vite',
          30_000,
        );
        const browser = await chromium
          .launch({ channel: 'msedge' })
          .catch(() => chromium.launch({ channel: 'chrome' }));
        let workspaceId: string;
        try {
          const page = await browser.newPage();
          await page.goto(`${url}${path}/versions`);
          await page.getByLabel('Username').fill('admin');
          await page.getByLabel('Password').fill(ADMIN_PASSWORD);
          await page.getByRole('button', { name: 'Sign in' }).click();
          let dispatched = 0;
          const direct = (request: { method(): string; url(): string }) =>
            request.method() === 'POST' && request.url().endsWith('/workspaces');
          page.on('request', (request) => {
            if (direct(request)) dispatched++;
          });
          const issued = page.waitForResponse((response) => direct(response.request()));
          await page
            .locator(`li[aria-labelledby="version-${master.versionId}"]`)
            .getByRole('button', { name: /in Remote Volatile$/ })
            .click();
          const response = await issued;
          expect(response.status(), await response.text()).toBe(202);
          const workspace = remoteSessionSchema.parse(await response.json());
          expect(workspace.baseVersionId).toBe(master.versionId);
          workspaceId = workspace.id;
          await page.waitForURL('**/run#vm-execution-heading');
          await page.reload();
          await page.getByLabel('Version', { exact: true }).waitFor();
          expect(dispatched).toBe(1);
        } finally {
          await browser.close();
        }
        const workspace = await waitFor(
          async () => {
            const current = remoteSessionSchema.parse(
              (await admin.get(`/admin/workspaces/${workspaceId}`)).json(),
            );
            if (current.state === 'failed') throw new Error(JSON.stringify(current.error));
            return current.state === 'running' && current.sessionId ? current : null;
          },
          'managed 86Box to start',
          90_000,
        );
        sessionId = workspace.sessionId ?? undefined;
        const running = vmSessionSchema.parse(
          (await admin.get(`/admin/sessions/${sessionId}`)).json(),
        );
        expect(running).toMatchObject({ emulatorPackageId: packageId, mode: 'remote_volatile' });
        const guestImage = join(workspace.localDirectory!, 'boot.img');
        await waitFor(
          async () => {
            const image = await open(guestImage, 'r');
            try {
              const marker = Buffer.alloc(8);
              await image.read(marker, 0, 8, 512);
              return marker.toString('ascii') === 'C1EBOOT!';
            } finally {
              await image.close();
            }
          },
          '86Box guest BIOS to write the boot receipt',
          60_000,
        );
        expect((await readFile(join(root, 'boot.img'))).subarray(512, 520)).toEqual(
          Buffer.alloc(8),
        );
      } finally {
        vite.kill();
        if (sessionId) {
          const stopped = await admin.request({
            method: 'POST',
            url: `/admin/sessions/${sessionId}/stop`,
            payload: { force: true, confirmVmName: name },
          });
          expect(stopped.statusCode, stopped.body).toBe(202);
          await waitFor(
            async () => {
              const session = vmSessionSchema.parse(
                (await admin.get(`/admin/sessions/${sessionId}`)).json(),
              );
              return ['stopped', 'exited'].includes(session.state);
            },
            'the disposable guest process to exit',
            30_000,
          );
        }
      }
    },
    240_000,
  );

  it.runIf(Boolean(process.env.EMUCAT_C1B_REAL_SOURCE))(
    'C1b-R1 registers and verifies the real 86Box directory through the browser',
    async () => {
      const source = process.env.EMUCAT_C1B_REAL_SOURCE!;
      const before = await fingerprint(source);
      const associated = await admin.request({
        method: 'PUT',
        url: `/admin/repositories/${repositoryId}/agents/${agentId}`,
      });
      expect(associated.statusCode).toBe(200);
      const web = resolve(import.meta.dirname, '../../web');
      const vite = spawn(
        process.execPath,
        [join(web, 'node_modules', 'vite', 'bin', 'vite.js'), '--host', '127.0.0.1', '--port', '0'],
        {
          cwd: web,
          env: { ...process.env, NO_COLOR: '1', VITE_API_PROXY_TARGET: `http://127.0.0.1:${port}` },
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      );
      let output = '';
      vite.stdout.on('data', (data) => {
        output += String(data);
      });
      vite.stderr.on('data', (data) => {
        output += String(data);
      });
      try {
        const url = await waitFor(
          () => /Local:\s+(http:\/\/127\.0\.0\.1:\d+)/.exec(output)?.[1],
          'Vite',
          30_000,
        );
        const browser = process.env.EMUCAT_BROWSER_PATH
          ? await chromium.launch({ executablePath: process.env.EMUCAT_BROWSER_PATH })
          : await chromium
              .launch({ channel: 'msedge' })
              .catch(() => chromium.launch({ channel: 'chrome' }));
        try {
          const page = await browser.newPage();
          await page.goto(`${url}/admin/emulator-library`);
          await page.getByLabel('Username').fill('admin');
          await page.getByLabel('Password').fill(ADMIN_PASSWORD);
          await page.getByRole('button', { name: 'Sign in' }).click();
          await page.getByRole('button', { name: 'Register Package', exact: true }).click();
          await page.getByLabel('Target repository').selectOption(repositoryId);
          await page.getByLabel('Windows x64 Agent').selectOption(agentId);
          await page.getByLabel(/Use the Agent/).uncheck();
          await page.getByLabel('Local source directory', { exact: true }).fill(source);
          await page.getByLabel('Variant (optional)').fill('R1 browser qualification');
          await page.getByRole('button', { name: 'Inspect source' }).click();
          const card = page.locator('article').filter({
            has: page.getByRole('heading', { name: 'Register R1 browser qualification' }),
          });
          await card
            .getByRole('heading', { name: 'Review 86Box 4.2.1' })
            .waitFor({ timeout: 90_000 });
          await card.getByText('1003', { exact: true }).waitFor();
          await card.getByText(/discord_game_sdk\.dll.*gsdll64\.dll/).waitFor();
          const packageId = '1d9ca3fc8167d21bcfe8ad102b754fa721482337608029120cdb579585c85857';
          await card.getByText(packageId, { exact: true }).waitFor();
          if (outsideLan) {
            const sockets = new Set<Socket>();
            let accepted = false;
            // Accept TCP but withhold the SSH banner; the Agent's configured timeout must drive fallback.
            const stalled = createServer((socket) => {
              accepted = true;
              sockets.add(socket);
              socket.once('close', () => sockets.delete(socket));
            });
            await new Promise<void>((ready, fail) => {
              stalled.once('error', fail);
              stalled.listen(agentSftpPort, '127.0.0.1', ready);
            });
            try {
              await card.getByRole('button', { name: 'Register package' }).click();
              const connecting = card
                .getByRole('status')
                .filter({ hasText: 'Connecting to repository' });
              await connecting.waitFor({ timeout: 60_000 });
              await waitFor(() => accepted, 'the Agent to reach the stalled SSH handshake', 30_000);
              expect(await connecting.textContent()).toContain('Preparing');
              await connecting.waitFor({ state: 'hidden', timeout: 90_000 });
            } finally {
              for (const socket of sockets) socket.destroy();
              await new Promise<void>((done) => stalled.close(() => done()));
            }
          } else {
            await card.getByRole('button', { name: 'Register package' }).click();
          }
          await page.goto(url); // Server and Agent own the operation, not this page.
          const registered = await waitFor(
            async () => {
              const list = await admin.get(packageOps);
              expect(list.statusCode, list.body).toBe(200);
              return list
                .json<{ operations: unknown[] }>()
                .operations.map((operation) => packageOperationSchema.parse(operation))
                .find(
                  (operation) =>
                    operation.variant === 'R1 browser qualification' &&
                    operation.state === 'succeeded',
                );
            },
            'the package to commit while the library is closed',
            240_000,
          );
          expect(registered.transport).toBe(outsideLan ? 'relay' : 'sftp');
          await page.goto(`${url}/admin/emulator-library`);
          const history = page
            .locator('details')
            .filter({ has: page.getByText(/^Operation history \(/) });
          const historySummary = history.getByText(/^Operation history \(/);
          await historySummary.waitFor({ timeout: 60_000 });
          expect(await history.getAttribute('open')).toBeNull();
          await historySummary.click();
          const importRow = history.getByRole('row').filter({ hasText: /^import/ });
          await importRow.getByText('Completed', { exact: true }).click();
          await importRow
            .getByText(outsideLan ? 'HTTPS relay' : 'Direct SFTP', { exact: true })
            .waitFor();
          await importRow.getByRole('link', { name: '4.2.1', exact: true }).click();
          await page.getByLabel('Windows x64 Agent').selectOption(agentId);
          const verification = page
            .locator('article')
            .filter({ has: page.getByRole('heading', { name: 'Verify package' }) });
          const confirmedVerification = async () =>
            waitFor(
              async () => {
                const list = await admin.get(packageOps);
                expect(list.statusCode, list.body).toBe(200);
                return list
                  .json<{ operations: unknown[] }>()
                  .operations.map((job) => packageOperationSchema.parse(job))
                  .find((job) => job.kind === 'verify' && job.state === 'succeeded');
              },
              'package verification to finish',
              120_000,
            );
          if (outsideLan) {
            // Refuse the database receipt after repository verification, then restore direct
            // reachability on the same configured endpoint before retrying the same operation.
            await context.pool
              .query(`CREATE TRIGGER c1b_r1_fail_verify BEFORE UPDATE ON emulator_packages
              FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'disposable verification failure'`);
            try {
              await page.getByRole('button', { name: 'Verify integrity' }).click();
              await verification
                .getByRole('button', { name: 'Retry or reconcile' })
                .waitFor({ timeout: 120_000 });
            } finally {
              await context.pool.query('DROP TRIGGER c1b_r1_fail_verify');
            }
            const sockets = new Set<Socket>();
            const bridge = createServer((inbound) => {
              const outbound = createConnection(sftp.port, '127.0.0.1');
              for (const socket of [inbound, outbound]) {
                sockets.add(socket);
                socket.on('error', () => {
                  inbound.destroy();
                  outbound.destroy();
                });
                socket.once('close', () => sockets.delete(socket));
              }
              inbound.pipe(outbound).pipe(inbound);
            });
            await new Promise<void>((ready, fail) => {
              bridge.once('error', fail);
              bridge.listen(agentSftpPort, '127.0.0.1', ready);
            });
            try {
              await verification.getByRole('button', { name: 'Retry or reconcile' }).click();
              expect((await confirmedVerification()).transport).toBe('sftp');
            } finally {
              for (const socket of sockets) socket.destroy();
              await new Promise<void>((done) => bridge.close(() => done()));
            }
          } else {
            await page.getByRole('button', { name: 'Verify integrity' }).click();
            expect((await confirmedVerification()).transport).toBe('sftp');
          }
          const key = `emulator-packages/86box/${packageId}.zip`;
          expect(sftp.exec(`sha256sum '/srv/sftp/repo/${key}' | cut -d' ' -f1`)).toBe(
            '46dfc5513de16d374a53ee47d3f4d1b0a6e8f050368fcb4d9f6bc320c8cb0d5f',
          );
          expect(await fingerprint(source)).toEqual(before);
        } finally {
          await browser.close();
        }
      } finally {
        vite.kill();
      }
    },
    480_000,
  );
  async function authorizePackage(kind: 'import' | 'verify' | 'delete', packageId?: string) {
    const associated = await admin.request({
      method: 'PUT',
      url: `/admin/repositories/${repositoryId}/agents/${agentId}`,
    });
    expect(associated.statusCode).toBe(200);
    const response = await admin.request({
      method: 'POST',
      url: packageOps,
      payload: {
        requestId: randomUUID(),
        agentId,
        kind,
        ...(kind === 'import' ? { repositoryId, variant: 'C1b qualification' } : { packageId }),
      },
    });
    expect(response.statusCode, response.body).toBe(202);
    return packageOperationSchema.parse(response.json());
  }
  async function readPackageOperation(id: string) {
    return packageOperationSchema.parse((await admin.get(`${packageOps}/${id}`)).json());
  }
  async function inspectPackageSource(root: string, version?: string) {
    const dryRun = startAgent(
      'emulator-package',
      'inspect-source',
      '--directory',
      root,
      ...(version ? ['--version', version] : []),
    );
    expect(await dryRun.exited, dryRun.output()).toBe(0);
    return JSON.parse(dryRun.output()) as {
      packageId: string;
      manifest: { emulatorVersion: string; files: { path: string }[] };
    };
  }
  function registerPackage(root: string, operation: string, manifest: string, version?: string) {
    return startAgent(
      'emulator-package',
      'register',
      '--directory',
      root,
      '--operation',
      operation,
      '--confirm-package',
      manifest,
      ...(version ? ['--version', version] : []),
    );
  }
  async function operatePackage(operation: string) {
    const child = startAgent('emulator-package', 'operate', '--operation', operation);
    expect(await child.exited, child.output()).toBe(0);
    const state = await readPackageOperation(operation);
    expect(state.state).toBe('succeeded');
    return state;
  }

  it(
    'C1b recovers real direct SFTP and lost commit, supports duplicates and variants, and restores a paired checkpoint',
    async () => {
      const root = join(directory, 'synthetic 86box runtime');
      await mkdir(join(root, 'roms'), { recursive: true });
      const exe = Buffer.alloc(1024);
      exe.write('MZ');
      exe.writeUInt32LE(128, 60);
      exe.write('PE\0\0', 128, 'ascii');
      for (const [offset, value] of [
        [132, 0x8664],
        [134, 1],
        [148, 240],
        [150, 0x22],
        [152, 0x20b],
        [220, 3],
      ] as const) {
        exe.writeUInt16LE(value, offset);
      }
      for (const [offset, value] of [
        [184, 0x1000],
        [188, 512],
        [208, 0x2000],
        [212, 512],
        [260, 16],
      ] as const) {
        exe.writeUInt32LE(value, offset);
      }
      exe.write('.text', 392);
      await writeFile(join(root, '86Box.exe'), exe);
      const rom = join(root, 'roms', 'synthetic.bin');
      await writeFile(rom, randomBytes(24 * 1024 * 1024));
      const before = await fingerprint(root);
      const initialFiles = sftp.files();
      const preview = await inspectPackageSource(root, '4.2.1');
      expect(sftp.files()).toEqual(initialFiles);
      const operation = await authorizePackage('import');
      const staging = `emulator-packages/.staging/${operation.id}.part`;
      const key = `emulator-packages/86box/${preview.packageId}.zip`;
      const hash = () => sftp.exec(`sha256sum '/srv/sftp/repo/${key}' | cut -d' ' -f1`);
      const received = () => apiSockets.reduce((sum, socket) => sum + socket.bytesRead, 0);
      const bytesBefore = received();
      const held = sftp.holdUploads('emulator-packages');
      const uploading = registerPackage(root, operation.id, preview.packageId, '4.2.1');
      await held;
      expect(sftp.files()).toContain(staging);
      sftp.killSessions();
      expect(await uploading.exited).not.toBe(0);
      expect(await readPackageOperation(operation.id)).toMatchObject({
        state: 'prepared',
        lastError: 'sftp_unavailable',
      });
      expect(sftp.files()).not.toContain(key);

      await context.pool
        .query(`CREATE TRIGGER c1b_fail_publication BEFORE UPDATE ON emulator_packages
        FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'disposable publication failure'`);
      try {
        const failedCommit = startAgent('emulator-package', 'operate', '--operation', operation.id);
        expect(await failedCommit.exited, failedCommit.output()).not.toBe(0);
        expect(sftp.files()).toContain(key);
        expect(await readPackageOperation(operation.id)).toMatchObject({ state: 'prepared' });
      } finally {
        await context.pool.query('DROP TRIGGER c1b_fail_publication');
      }
      const publishedHash = hash();
      const receipt = await operatePackage(operation.id);
      expect(receipt.package?.archiveSha256).toBe(publishedHash);
      expect(received() - bytesBefore).toBeLessThan(128 * 1024);
      expect(await fingerprint(root)).toEqual(before);

      const duplicate = await authorizePackage('import');
      const reimport = registerPackage(root, duplicate.id, preview.packageId, '4.2.1');
      expect(await reimport.exited, reimport.output()).toBe(0);
      expect((await readPackageOperation(duplicate.id)).package).toEqual(receipt.package);
      expect(hash()).toBe(publishedHash);
      await writeFile(rom, 'a different synthetic ROM for the same emulator version');
      const variant = await inspectPackageSource(root, '4.2.1');
      expect(variant.packageId).not.toBe(preview.packageId);
      const variantOp = await authorizePackage('import');
      const other = registerPackage(root, variantOp.id, variant.packageId, '4.2.1');
      expect(await other.exited, other.output()).toBe(0);
      expect(sftp.files()).toContain(`emulator-packages/86box/${variant.packageId}.zip`);

      // A matched logical checkpoint of the two new tables and the exact package subtree, only in this test world.
      sftp.exec('tar -C /srv/sftp/repo -cf /tmp/c1b-checkpoint.tar emulator-packages');
      const db = await context.pool.getConnection();
      try {
        await db.query(
          'CREATE TEMPORARY TABLE package_state_backup SELECT * FROM emulator_packages',
        );
        await db.query(
          'CREATE TEMPORARY TABLE package_ops_backup SELECT * FROM emulator_package_operations',
        );
        await db.query('DELETE FROM emulator_package_operations');
        await db.query('DELETE FROM emulator_packages');
        sftp.exec('mv /srv/sftp/repo/emulator-packages /tmp/old-emulator-packages');
        expect(sftp.files()).not.toContain(key);
        sftp.exec('tar -C /srv/sftp/repo -xf /tmp/c1b-checkpoint.tar');
        await db.query('INSERT INTO emulator_packages SELECT * FROM package_state_backup');
        await db.query(`INSERT INTO emulator_package_operations
          (id, kind, state, agent_id, repository_id, requested_by_user_id, package_id, variant, last_error, created_at)
          SELECT id, kind, state, agent_id, repository_id, requested_by_user_id, package_id, variant, last_error, created_at
          FROM package_ops_backup`);
      } finally {
        db.release();
      }
      expect(hash()).toBe(publishedHash);
      await operatePackage((await authorizePackage('verify', preview.packageId)).id);
      await operatePackage((await authorizePackage('delete', preview.packageId)).id);
      await operatePackage((await authorizePackage('delete', variant.packageId)).id);
      expect(sftp.files()).toEqual(initialFiles);
    },
    LONG,
  );

  it.runIf(Boolean(process.env.EMUCAT_C1B_REAL_SOURCE))(
    'C1b qualifies the private 4.2.1 directory on disposable SFTP',
    async () => {
      const root = process.env.EMUCAT_C1B_REAL_SOURCE!;
      const before = await fingerprint(root);
      const preview = await inspectPackageSource(root);
      expect(preview.manifest.emulatorVersion).toBe('4.2.1');
      expect(preview.manifest.files).toHaveLength(1003);
      expect(preview.manifest.files.map((file) => file.path)).toEqual(
        expect.arrayContaining([
          '86Box.exe',
          'discord_game_sdk.dll',
          'gsdll64.dll',
          'roms/LICENSE',
        ]),
      );
      const operation = await authorizePackage('import');
      const child = registerPackage(root, operation.id, preview.packageId);
      expect(await child.exited).toBe(0);
      const receipt = await readPackageOperation(operation.id);
      expect(receipt.state).toBe('succeeded');
      expect(receipt.package?.expandedSizeBytes).toBe(158_214_160);
      const key = `/srv/sftp/repo/emulator-packages/86box/${preview.packageId}.zip`;
      expect(sftp.exec(`sha256sum '${key}' | cut -d' ' -f1`)).toBe(receipt.package?.archiveSha256);
      await operatePackage((await authorizePackage('verify', preview.packageId)).id);
      await operatePackage((await authorizePackage('delete', preview.packageId)).id);
      expect(await fingerprint(root)).toEqual(before);
      console.info('C1b real 4.2.1 qualified package metadata', JSON.stringify(receipt.package));
    },
    480_000,
  );
  it('tests the repository through the agent, and records the trusted key', async () => {
    const associated = await admin.request({
      method: 'PUT',
      url: `/admin/repositories/${repositoryId}/agents/${agentId}`,
    });
    expect(associated.statusCode, associated.body).toBe(200);
    const started = await admin.request({
      method: 'POST',
      url: `/admin/repositories/${repositoryId}/agents/${agentId}/health-check`,
    });
    expect(started.statusCode, started.body).toBe(202);
    const summary = await waitFor(async () => {
      const { repositories } = repositoryListResponseSchema.parse(
        (await admin.get('/admin/repositories')).json(),
      );
      return repositories[0]?.agents[0]?.checkInProgress === false ? repositories[0] : null;
    }, 'the health check');
    expect(summary.status, JSON.stringify(summary)).toBe('healthy');
    expect(summary.agents[0]?.hostKeyFingerprint).toBe(fingerprintOf(hostKey));
    expect(summary.lastSuccessfulCheckAt).not.toBeNull();
    expect(sftp.files(), 'the check left nothing behind').toEqual([]);
  });

  it(
    'copies a VM directly to the repository, verified, without passing through the API',
    async () => {
      const root = await makeQemuVm('Copy Me', 48);
      const before = await fingerprint(root);
      const bytesBefore = apiSockets.reduce((sum, socket) => sum + socket.bytesRead, 0);

      const operation = await register('Copy Me', 'qemu', 'copy');
      const done = await finished(operation.id);
      expect(done, JSON.stringify(done)).toMatchObject({
        state: 'succeeded',
        localCopy: 'preserved',
        error: null,
      });

      // Local source preservation.
      expect(await fingerprint(root)).toEqual(before);

      // Direct transfer: the archive is tens of megabytes, and the API received only small messages.
      const received = apiSockets.reduce((sum, socket) => sum + socket.bytesRead, 0) - bytesBefore;
      expect(done.archive?.sizeBytes).toBeGreaterThan(48 * 1024 * 1024);
      expect(received, 'bytes the API received').toBeLessThan(512 * 1024);

      // The server's own tools confirm the hash the agent reported, without either of them trusting it.
      expect(sftp.files()).toEqual([`archives/qemu/copy me/${done.versionId}.zip`]);
      const path = `/srv/sftp/repo/${done.archiveKey}`;
      expect(sftp.exec(`sha256sum '${path}' | cut -d' ' -f1`)).toBe(done.archive?.sha256);
      expect(Number(sftp.exec(`stat -c %s '${path}'`))).toBe(done.archive?.sizeBytes);

      // The ZIP's contents and manifest.
      const listing = sftp.exec(`unzip -l '${path}'`);
      for (const name of [
        'run.bat',
        'disk.qcow2',
        'nvram/state.bin',
        'nvram/empty/',
        '.emucat-manifest.json',
      ]) {
        expect(listing, name).toContain(name);
      }
      expect(listing).not.toContain('Copy Me/');
      const manifest = JSON.parse(sftp.exec(`unzip -p '${path}' .emucat-manifest.json`)) as {
        manifestVersion: number;
        vmName: string;
        fileCount: number;
        entries: { path: string; type: string; sha256?: string; sizeBytes?: number }[];
      };
      expect(manifest).toMatchObject({ manifestVersion: 1, vmName: 'Copy Me', fileCount: 3 });
      expect(manifest.entries.map((entry) => entry.path)).toEqual(
        [...manifest.entries.map((entry) => entry.path)].sort(),
      );
      const disk = manifest.entries.find((entry) => entry.path === 'disk.qcow2');
      expect(disk?.sha256).toBe(
        createHash('sha256')
          .update(await readFile(join(root, 'disk.qcow2')))
          .digest('hex'),
      );
      // Extracting it, on the server, gives back exactly the source's bytes.
      expect(sftp.exec(`unzip -p '${path}' disk.qcow2 | sha256sum | cut -d' ' -f1`)).toBe(
        disk?.sha256,
      );
    },
    LONG,
  );

  it('creates exactly one master, and a private catalog entry', async () => {
    const masters = await mastersOf('Copy Me');
    expect(masters).toHaveLength(1);
    expect(masters[0]).toMatchObject({ parent_version_id: null, snapshot_name: null });
    const privateList = await admin.get('/admin/vms');
    expect(
      privateList.json<{ items: { vmName: string; visibility: string }[] }>().items,
    ).toMatchObject([{ vmName: 'Copy Me', visibility: 'private' }]);
    const publicList = await server.inject({
      url: '/api/v1/catalog/vms',
      headers: { host: 'emucat.test' },
    });
    expect(publicList.json<{ items: unknown[] }>().items).toEqual([]);
    const [state] = await context.pool.execute<RowDataPacket[]>(
      'SELECT * FROM agent_vm_state WHERE vm_name = ?',
      ['Copy Me'],
    );
    expect(state[0]).toMatchObject({
      execution_state: 'idle',
      content_status: 'verified',
      local_source_version_id: masters[0]?.id,
    });
  });

  it('refuses to register the same VM twice', async () => {
    const discovery = await discover('Copy Me');
    expect(discovery.vms.find((vm) => vm.vmName === 'Copy Me')?.registered).toBe(true);
    const response = await admin.request({
      method: 'POST',
      url: '/admin/registrations',
      payload: {
        agentId,
        repositoryId,
        emulatorType: 'qemu',
        vmName: 'Copy Me',
        mode: 'copy',
        discoveryOperationId: discovery.id,
      },
    });
    expect(response.statusCode).toBe(409);
    expect(await mastersOf('Copy Me')).toHaveLength(1);
  });

  it(
    'snapshots the copy as a child of its master, without changing the master or the copy',
    async () => {
      const [master] = await mastersOf('Copy Me');
      const masterKey = `/srv/sftp/repo/archives/qemu/copy me/${master?.id as string}.zip`;
      const masterSha = sftp.exec(`sha256sum '${masterKey}' | cut -d' ' -f1`);
      const root = join(qemu, 'Copy Me');
      await writeFile(join(root, 'nvram/state.bin'), randomBytes(4096));
      const before = await fingerprint(root);

      const requestId = randomUUID();
      const request = () =>
        admin.request({
          method: 'POST',
          url: '/admin/vms/qemu/Copy Me/snapshots',
          payload: { agentId, parentVersionId: master?.id, requestId },
        });
      const response = await request();
      expect(response.statusCode, response.body).toBe(202);
      const operation = registrationOperationSchema.parse(response.json());
      // A repeated click is the same snapshot.
      expect(registrationOperationSchema.parse((await request()).json()).id).toBe(operation.id);

      const done = await finished(operation.id);
      expect(done, JSON.stringify(done)).toMatchObject({
        state: 'succeeded',
        mode: 'snapshot',
        localCopy: 'preserved',
        parentVersionId: master?.id,
      });
      expect(await fingerprint(root), 'the copy was only read').toEqual(before);
      const path = `/srv/sftp/repo/${done.archiveKey}`;
      expect(sftp.exec(`sha256sum '${path}' | cut -d' ' -f1`)).toBe(done.archive?.sha256);
      expect(sftp.exec(`sha256sum '${masterKey}' | cut -d' ' -f1`), 'the master').toBe(masterSha);
      expect(sftp.files().filter((file) => file.startsWith('archives/.staging'))).toEqual([]);

      const [rows] = await context.pool.execute<RowDataPacket[]>(
        'SELECT kind, parent_version_id FROM vm_versions WHERE id = ?',
        [done.versionId],
      );
      expect(rows[0]).toMatchObject({ kind: 'snapshot', parent_version_id: master?.id });
      const [state] = await context.pool.execute<RowDataPacket[]>(
        'SELECT local_source_version_id, content_status FROM agent_vm_state WHERE vm_name = ?',
        ['Copy Me'],
      );
      expect(state[0]).toMatchObject({
        local_source_version_id: done.versionId,
        content_status: 'verified',
      });

      // The copy now comes from the snapshot: naming the master as the parent again is refused.
      const stale = await admin.request({
        method: 'POST',
        url: '/admin/vms/qemu/Copy Me/snapshots',
        payload: { agentId, parentVersionId: master?.id, requestId: randomUUID() },
      });
      expect(stale.statusCode).toBe(409);
      expect(stale.json<{ error: { code: string } }>().error.code).toBe('snapshot_parent_mismatch');
    },
    LONG,
  );

  it(
    'transfers a disposable VM, deleting it only after the verified commit',
    async () => {
      const root = await makeQemuVm('Transfer Me', 8);
      const operation = await register('Transfer Me', 'qemu', 'transfer');
      const done = await finished(operation.id);
      expect(done, JSON.stringify(done)).toMatchObject({
        state: 'succeeded',
        localCopy: 'removed',
      });

      expect(existsSync(root), 'the local VM is gone').toBe(false);
      expect((await readdir(qemu)).filter((name) => name.startsWith('.emucat-removing'))).toEqual(
        [],
      );
      expect(await mastersOf('Transfer Me')).toHaveLength(1);
      const path = `/srv/sftp/repo/${done.archiveKey}`;
      expect(sftp.exec(`sha256sum '${path}' | cut -d' ' -f1`)).toBe(done.archive?.sha256);
      const [state] = await context.pool.execute<RowDataPacket[]>(
        'SELECT * FROM agent_vm_state WHERE vm_name = ?',
        ['Transfer Me'],
      );
      expect(state[0]).toMatchObject({ execution_state: 'absent', local_source_version_id: null });
    },
    LONG,
  );

  it(
    'transfers a VM whatever its screenshots hold, and archives none, in a transfer or a copy',
    async () => {
      const root = join(box86, 'Has Media');
      await mkdir(join(root, 'screenshots'), { recursive: true });
      await writeFile(join(root, '86box.cfg'), 'machine = x\n');
      await writeFile(join(root, 'disk.img'), randomBytes(4096));
      // Not an image, so the server could never accept it. Screenshots are not VM state (decision 0051): what
      // they hold decides nothing about a transfer, and they are never archived.
      await writeFile(join(root, 'screenshots', 'one.png'), 'a screenshot');

      const transfer = await register('Has Media', '86box', 'transfer');
      const moved = await finished(transfer.id);
      expect(moved, JSON.stringify(moved)).toMatchObject({
        state: 'succeeded',
        localCopy: 'removed',
        error: null,
      });
      expect(existsSync(root)).toBe(false);
      expect(await mastersOf('Has Media')).toHaveLength(1);
      const archived = sftp.exec(`unzip -l '/srv/sftp/repo/${moved.archiveKey}'`);
      expect(archived).toContain('86box.cfg');
      expect(archived).toContain('disk.img');
      expect(archived).not.toMatch(/screenshots/i);

      const other = join(box86, 'Has Media Too');
      await mkdir(join(other, 'screenshots'), { recursive: true });
      await writeFile(join(other, '86box.cfg'), 'machine = x\n');
      await writeFile(join(other, 'screenshots', 'one.png'), 'a screenshot');
      const otherBefore = await fingerprint(other);
      const copied = await register('Has Media Too', '86box', 'copy');
      const done = await finished(copied.id);
      expect(done.state, JSON.stringify(done)).toBe('succeeded');
      const listing = sftp.exec(`unzip -l '/srv/sftp/repo/${done.archiveKey}'`);
      expect(listing).toContain('86box.cfg');
      expect(listing).not.toMatch(/screenshots/i);
      expect(await fingerprint(other)).toEqual(otherBefore);
    },
    LONG,
  );

  it(
    'refuses a nonportable 86Box copy or transfer and a later invalid snapshot without changing the source',
    async () => {
      const associated = await admin.request({
        method: 'PUT',
        url: `/admin/repositories/${repositoryId}/agents/${agentId}`,
      });
      expect(associated.statusCode, associated.body).toBe(200);
      const name = 'C2 synthetic media';
      const root = join(box86, name);
      const outside = join(box86, 'C2 external.img');
      await mkdir(root, { recursive: true });
      await writeFile(outside, Buffer.alloc(512, 7));
      await writeFile(join(root, 'disk.img'), Buffer.alloc(512, 13));
      const settings = '[Hard disks]\nhdd_01_parameters = 63, 16, 200, 0, scsi\n';
      const invalid = `${settings}hdd_01_fn = ../C2 external.img\n`;
      const config = join(root, '86box.cfg');
      await writeFile(config, invalid);
      const originalArchivePaths = sftp.files().sort();
      const before = await fingerprint(root);
      for (const mode of ['copy', 'transfer'] as const) {
        const request = await register(name, '86box', mode);
        const done = await finished(request.id);
        expect(done).toMatchObject({
          state: 'failed',
          error: {
            code: 'source_media_invalid',
            message: expect.stringContaining('../C2 external.img'),
          },
        });
        expect(await fingerprint(root)).toEqual(before);
        expect(await mastersOf(name)).toHaveLength(0);
        expect(sftp.files().sort()).toEqual(originalArchivePaths);
      }

      await writeFile(config, `${settings}hdd_01_fn = disk.img\n`);
      const registered = await finished((await register(name, '86box', 'copy')).id);
      expect(registered.state, JSON.stringify(registered)).toBe('succeeded');
      const stored = sftp.files().sort();
      await writeFile(config, invalid);
      const beforeSnapshot = await fingerprint(root);
      const response = await admin.request({
        method: 'POST',
        url: `/admin/vms/86box/${encodeURIComponent(name)}/snapshots`,
        payload: { agentId, parentVersionId: registered.versionId, requestId: randomUUID() },
      });
      expect(response.statusCode, response.body).toBe(202);
      const snapshot = registrationOperationSchema.parse(response.json());
      expect(await finished(snapshot.id)).toMatchObject({
        state: 'failed',
        error: { code: 'source_media_invalid' },
      });
      await expectPublicationLabel(snapshot.id, 'snapshot');
      expect(await fingerprint(root)).toEqual(beforeSnapshot);
      expect(await readFile(outside)).toEqual(Buffer.alloc(512, 7));
      expect(sftp.files().sort()).toEqual(stored);
      expect(await mastersOf(name)).toMatchObject([{ id: registered.versionId }]);
      const remasterPath = `/admin/vms/86box/${encodeURIComponent(name)}/remaster/local`;
      const preview = await admin.get(`${remasterPath}?agentId=${agentId}`);
      expect(preview.statusCode, preview.body).toBe(200);
      const remaster = await admin.request({
        method: 'POST',
        url: remasterPath,
        payload: {
          agentId,
          requestId: randomUUID(),
          expectedRevision: preview.json().revision,
          confirmVmName: name,
        },
      });
      expect(remaster.statusCode, remaster.body).toBe(202);
      const failedRemaster = await waitFor(async () => {
        const status = remasterOperationSchema.parse(
          (await admin.get(`/admin/remasters/${remaster.json().id}`)).json(),
        );
        return status.state === 'failed' ? status : null;
      }, 'the remaster to refuse the active external disk');
      await expectPublicationLabel(failedRemaster.registrationOperationId, 'remaster');
      expect(await fingerprint(root)).toEqual(beforeSnapshot);
      expect(sftp.files().sort()).toEqual(stored);
      expect(await mastersOf(name)).toMatchObject([{ id: registered.versionId }]);
      await writeFile(config, `${settings}hdd_01_fn = disk.img\n`);
      const corrected = await admin.request({
        method: 'POST',
        url: `/admin/vms/86box/${encodeURIComponent(name)}/snapshots`,
        payload: { agentId, parentVersionId: registered.versionId, requestId: randomUUID() },
      });
      expect(corrected.statusCode, corrected.body).toBe(202);
      const saved = await finished(registrationOperationSchema.parse(corrected.json()).id);
      expect(saved).toMatchObject({ state: 'succeeded', parentVersionId: registered.versionId });
      expect(sftp.exec(`unzip -l '/srv/sftp/repo/${saved.archiveKey}'`)).toContain('disk.img');
      expect(await mastersOf(name)).toMatchObject([{ id: registered.versionId }]);
    },
    LONG,
  );

  it(
    'requires a fresh operation-scoped confirmation for external removable media before publishing',
    async () => {
      const associated = await admin.request({
        method: 'PUT',
        url: `/admin/repositories/${repositoryId}/agents/${agentId}`,
      });
      expect(associated.statusCode, associated.body).toBe(200);
      const name = 'C2 removable media';
      const root = join(box86, name);
      const config = join(root, '86box.cfg');
      const external = join(box86, 'C2 removable floppy.img');
      const floppy = Buffer.alloc(512, 29);
      await mkdir(root, { recursive: true });
      await writeFile(external, floppy);
      await writeFile(join(root, 'disk.img'), Buffer.alloc(512, 23));
      const configured =
        '[Hard disks]\nhdd_01_parameters = 63, 16, 200, 0, scsi\nhdd_01_fn = disk.img\n' +
        '[Floppy and CD-ROM drives]\nfdd_01_fn = ../C2 removable floppy.img\n' +
        'cdrom_01_parameters = 1, scsi\ncdrom_01_image_path = ../Missing disc.iso\n';
      await writeFile(config, configured);
      const initialArchivePaths = sftp.files().sort();
      const path = '/admin/86box-media-confirmations';
      for (const action of ['cancel', 'stale', 'continue'] as const) {
        const registration = await register(
          name,
          '86box',
          action === 'cancel' ? 'transfer' : 'copy',
        );
        const challenge = await waitFor(async () => {
          const response = await admin.get(path);
          expect(response.statusCode).toBe(200);
          return response
            .json<{ challengeId: string; operationId: string; warnings: string[] }[]>()
            .find((item) => item.operationId === registration.id);
        }, 'the registration media confirmation');
        expect(challenge.warnings).toHaveLength(2);
        expect(sftp.files().sort()).toEqual(initialArchivePaths);
        expect(await mastersOf(name)).toHaveLength(0);
        if (action === 'stale')
          await writeFile(config, `${configured}\n[Other peripherals]\ncustom = changed\n`);
        const response = await admin.request({
          method: 'POST',
          url: `${path}/${challenge.challengeId}`,
          payload: { proceed: action !== 'cancel' },
        });
        expect(response.statusCode, response.body).toBe(204);
        const outcome = await finished(registration.id);
        if (action === 'continue') {
          expect(outcome).toMatchObject({ state: 'succeeded', error: null });
          const listing = sftp.exec(`unzip -l '/srv/sftp/repo/${outcome.archiveKey}'`);
          expect(listing).toContain('disk.img');
          expect(listing).not.toContain('C2 removable floppy.img');
          expect(await mastersOf(name)).toHaveLength(1);
        } else {
          expect(outcome).toMatchObject(
            action === 'cancel'
              ? { state: 'cancelled' }
              : { state: 'failed', error: { code: 'source_changed' } },
          );
          expect(sftp.files().sort()).toEqual(initialArchivePaths);
          expect(await mastersOf(name)).toHaveLength(0);
        }
        if (action === 'stale') await writeFile(config, configured);
      }
      expect(await readFile(external)).toEqual(floppy);
      expect(await readFile(config, 'utf8')).toBe(configured);
    },
    LONG,
  );

  it.runIf(
    Boolean(process.env.EMUCAT_C21_86BOX_421_PACKAGE && process.env.EMUCAT_C21_86BOX_53_PACKAGE),
  )(
    'C2.1 confirms managed package starts and Dry Run, then clones the normalized tested workspace',
    async () => {
      const associated = await admin.request({
        method: 'PUT',
        url: `/admin/repositories/${repositoryId}/agents/${agentId}`,
      });
      expect(associated.statusCode, associated.body).toBe(200);
      const roots = [
        process.env.EMUCAT_C21_86BOX_421_PACKAGE!,
        process.env.EMUCAT_C21_86BOX_53_PACKAGE!,
      ];
      const packages: string[] = [];
      for (const root of roots) {
        const inspected = await inspectPackageSource(root);
        const operation = await authorizePackage('import');
        const upload = registerPackage(root, operation.id, inspected.packageId);
        expect(await upload.exited, upload.output().slice(-3000)).toBe(0);
        packages.push(inspected.packageId);
      }
      const [targetPackageId, emulatorPackageId] = packages;
      const name = 'C2 managed fixture';
      const root = join(box86, name);
      const outside = join(box86, 'C2 managed external floppy.img');
      const outsideBytes = Buffer.alloc(360 * 1024);
      await mkdir(root, { recursive: true });
      await writeFile(outside, outsideBytes);
      const boot = Buffer.from(outsideBytes);
      Buffer.from(
        'fa31c08ed0bc007c8ed88ec0fbbb007ec7074331c747024542c747044f4fc747065421b80103b9020031d2cd13ebfe',
        'hex',
      ).copy(boot);
      boot.writeUInt16LE(0xaa55, 510);
      await writeFile(join(root, 'boot.img'), boot);
      const config = [
        '[Machine]',
        'machine = ibmpc82',
        'cpu_family = 8088',
        'cpu_speed = 4772728',
        'cpu_multi = 1',
        'mem_size = 640',
        '[Video]',
        'gfxcard = cga',
        '[Floppy and CD-ROM drives]',
        'fdd_01_type = 525_2dd',
        'fdd_01_fn = boot.img',
        'fdd_02_type = 525_2dd',
        `fdd_02_fn = ${outside}`,
        '',
      ].join('\n');
      await writeFile(join(root, '86box.cfg'), config);
      await killAgent();
      await writeConfig(true);
      await startDaemon();
      const path = `/admin/vms/86box/${encodeURIComponent(name)}`;
      const mediaPath = '/admin/86box-media-confirmations';
      const confirm = async (operation: string, proceed: boolean) => {
        const challenge = await waitFor(
          async () => {
            const response = await admin.get(mediaPath);
            expect(response.statusCode).toBe(200);
            return response
              .json<
                { challengeId: string; operation: string; vmName: string; warnings: string[] }[]
              >()
              .find((item) => item.vmName === name && item.operation === operation);
          },
          `the ${operation} confirmation`,
          30_000,
        );
        expect(challenge.warnings.join(' ')).toContain('C2 managed external floppy.img');
        const decision = await admin.request({
          method: 'POST',
          url: `${mediaPath}/${challenge.challengeId}`,
          payload: { proceed },
        });
        expect(decision.statusCode, decision.body).toBe(204);
      };
      const readSession = async (id: string) =>
        vmSessionSchema.parse((await admin.get(`/admin/sessions/${id}`)).json());
      const active = new Set<string>();
      const stop = async (id: string) => {
        const response = await admin.request({
          method: 'POST',
          url: `/admin/sessions/${id}/stop`,
          payload: { force: true, confirmVmName: name },
        });
        expect(response.statusCode, response.body).toBe(202);
        await waitFor(
          async () => (await readSession(id)).state === 'stopped',
          'the managed 86Box process to end',
          30_000,
        );
        active.delete(id);
      };
      const start = async (id: string) => {
        active.add(id);
        return waitFor(
          async () => {
            const session = await readSession(id);
            if (session.state === 'failed') throw new Error(JSON.stringify(session.error));
            return session.state === 'running' ? session : null;
          },
          'the managed 86Box window',
          65_000,
        );
      };
      try {
        const request = await register(name, '86box', 'copy', emulatorPackageId);
        await confirm('register', true);
        const master = await finished(request.id);
        expect(master.state).toBe('succeeded');
        for (const emulatorExecution of ['persistent', 'volatile']) {
          const response = await admin.request({
            method: 'POST',
            url: '/admin/sessions',
            payload: {
              agentId,
              emulatorType: '86box',
              vmName: name,
              mode: 'local',
              emulatorExecution,
              requestId: randomUUID(),
            },
          });
          expect(response.statusCode, response.body).toBe(202);
          const { id } = vmSessionSchema.parse(response.json());
          await confirm('start', true);
          const running = await start(id);
          expect(running).toMatchObject({ emulatorPackageId, mode: 'local' });
          expect(running.emulatorExecution ?? 'persistent').toBe(emulatorExecution);
          if (emulatorExecution === 'volatile') expect(running.packagePlacement).toBe('temporary');
          else expect(['installed', 'reused']).toContain(running.packagePlacement);
          await stop(id);
        }
        const original = await fingerprint(root);
        const volatileRequest = await admin.request({
          method: 'POST',
          url: `${path}/workspaces`,
          payload: {
            agentId,
            versionId: master.versionId,
            mode: 'remote_volatile',
            requestId: randomUUID(),
          },
        });
        expect(volatileRequest.statusCode, volatileRequest.body).toBe(202);
        const volatile = remoteSessionSchema.parse(volatileRequest.json());
        const remote = async () =>
          remoteSessionSchema.parse((await admin.get(`/admin/workspaces/${volatile.id}`)).json());
        await confirm('volatile', true);
        const remoteId = await waitFor(
          async () => (await remote()).sessionId,
          'the volatile session',
        );
        expect(await start(remoteId)).toMatchObject({ mode: 'remote_volatile', emulatorPackageId });
        await stop(remoteId);
        await waitFor(
          async () => (await remote()).state === 'discarded',
          'the volatile workspace cleanup',
          90_000,
        );
        const dryRun = async () => {
          const response = await admin.request({
            method: 'POST',
            url: `${path}/dry-runs`,
            payload: {
              agentId,
              versionId: master.versionId,
              targetPackageId,
              requestId: randomUUID(),
            },
          });
          expect(response.statusCode, response.body).toBe(202);
          const ws = remoteSessionSchema.parse(response.json());
          return async () =>
            remoteSessionSchema.parse((await admin.get(`/admin/workspaces/${ws.id}`)).json());
        };
        const cancelled = await dryRun();
        await confirm('dry_run', false);
        await waitFor(
          async () => (await cancelled()).state === 'discarded',
          'the cancelled Dry Run to discard its copy',
          60_000,
        );
        const tested = await dryRun();
        await confirm('dry_run', true);
        const id = await waitFor(async () => (await tested()).sessionId, 'the Dry Run session');
        expect(await start(id)).toMatchObject({
          dryRun: true,
          packagePlacement: 'temporary',
          emulatorPackageId: targetPackageId,
        });
        const work = (await tested()).localDirectory!;
        await waitFor(
          async () =>
            (await readFile(join(work, 'boot.img'))).subarray(512, 520).toString('ascii') ===
            'C1EBOOT!',
          'a synthetic guest boot receipt in the tested copy',
          45_000,
        );
        await stop(id);
        const finishedTest = await waitFor(async () => {
          const current = await tested();
          return current.state === 'held' ? current : null;
        }, 'the stopped test workspace');
        const disk = join(work, 'tested.img');
        await writeFile(disk, Buffer.alloc(512, 35));
        await writeFile(
          join(work, '86box.cfg'),
          `${config}\n[Hard disks]\nhdd_01_parameters = 63, 16, 200, 0, ide\nhdd_01_fn = ${disk}\n`,
        );
        const result = await admin.request({
          method: 'POST',
          url: `/admin/workspaces/${finishedTest.id}/clone-tested`,
          payload: { vmName: 'C2 normalized clone', requestId: randomUUID() },
        });
        expect(result.statusCode, result.body).toBe(202);
        // The confirmation names the newly reserved clone, not the tested VM.
        const pending = await waitFor(
          async () =>
            (await admin.get(mediaPath))
              .json<{ challengeId: string; operation: string; vmName: string }[]>()
              .find((item) => item.vmName === 'C2 normalized clone' && item.operation === 'clone'),
          'the tested clone media confirmation',
        );
        expect(
          (
            await admin.request({
              method: 'POST',
              url: `${mediaPath}/${pending.challengeId}`,
              payload: { proceed: true },
            })
          ).statusCode,
        ).toBe(204);
        const completed = await waitFor(
          async () =>
            (await tested()).snapshot?.state === 'succeeded' ? (await tested()).snapshot : null,
          'the tested clone to publish',
          90_000,
        );
        expect(sftp.exec(`unzip -p '/srv/sftp/repo/${completed.archiveKey}' 86box.cfg`)).toMatch(
          /hdd_01_fn = tested\.img/,
        );
        await waitFor(
          async () => {
            const current = await tested();
            if (current.state === 'lost' || current.state === 'publish_failed') {
              throw new Error(JSON.stringify(current.error));
            }
            return current.state === 'discarded';
          },
          'the cloned test workspace cleanup',
          90_000,
        );
        const application = await dryRun();
        await confirm('dry_run', true);
        const applySession = await waitFor(
          async () => (await application()).sessionId,
          'the Apply test session',
        );
        await start(applySession);
        await stop(applySession);
        const toApply = await waitFor(async () => {
          const current = await application();
          return current.state === 'held' ? current : null;
        }, 'the Apply test workspace to be held');
        const applyConfig = join(toApply.localDirectory!, '86box.cfg');
        const invalid = `${config}\n[Hard disks]\nhdd_01_parameters = 63, 16, 200, 0, ide\nhdd_01_fn = ${outside}\n`;
        await writeFile(applyConfig, invalid);
        const archives = sftp.files().sort();
        const apply = await admin.request({
          method: 'POST',
          url: `/admin/workspaces/${toApply.id}/migrate-emulator-version`,
          payload: { action: 'apply', requestId: randomUUID() },
        });
        expect(apply.statusCode, apply.body).toBe(202);
        const failed = await waitFor(
          async () => {
            const current = await application();
            return current.state === 'publish_failed' ? current : null;
          },
          'the Apply operation to reject the external hard disk',
          60_000,
        );
        expect(failed.snapshot?.error).toMatchObject({ code: 'source_media_invalid' });
        await expectPublicationLabel(failed.snapshotOperationId, 'apply');
        expect(await readFile(applyConfig, 'utf8')).toBe(invalid);
        expect(await mastersOf(name)).toMatchObject([{ id: master.versionId }]);
        const [binding] = await context.pool.execute<RowDataPacket[]>(
          "SELECT emulator_package_id FROM virtual_machines WHERE emulator_type = '86box' AND vm_name = ?",
          [name],
        );
        expect(binding).toEqual([{ emulator_package_id: emulatorPackageId }]);
        expect(sftp.files().sort()).toEqual(archives);
        expect(await fingerprint(root)).toEqual(original);
        expect(await readFile(outside)).toEqual(outsideBytes);
      } finally {
        try {
          for (const id of active) {
            if ((await readSession(id)).state === 'running') await stop(id);
          }
        } finally {
          await killAgent();
          await writeConfig(false);
          await startDaemon();
        }
      }
    },
    480_000,
  );

  it(
    'retries an upload that was interrupted once, and ends with one verified master',
    async () => {
      const root = await makeQemuVm('Interrupted Once', 96);
      const held = sftp.holdUploads();
      const operation = await register('Interrupted Once', 'qemu', 'copy');
      await uploading(operation.id, held);
      sftp.killSessions();
      sftp.releaseUploads();
      const done = await finished(operation.id);
      expect(done.state, JSON.stringify(done)).toBe('succeeded');
      expect(existsSync(root)).toBe(true);
      expect(sftp.exec(`sha256sum '/srv/sftp/repo/${done.archiveKey}' | cut -d' ' -f1`)).toBe(
        done.archive?.sha256,
      );
      expect(await mastersOf('Interrupted Once')).toHaveLength(1);
      expect(sftp.files().filter((file) => file.startsWith('archives/.staging'))).toEqual([]);
    },
    LONG,
  );

  it(
    'fails safely when the upload keeps being interrupted, even for a transfer',
    async () => {
      const root = await makeQemuVm('Keeps Failing', 96);
      const before = await fingerprint(root);
      const held = sftp.holdUploads();
      const operation = await register('Keeps Failing', 'qemu', 'transfer');
      await uploading(operation.id, held);
      const killer = setInterval(() => sftp.killSessions(), 150);
      sftp.releaseUploads();
      let done: RegistrationOperation;
      try {
        done = await finished(operation.id);
      } finally {
        clearInterval(killer);
      }
      expect(done.state, JSON.stringify(done)).toBe('failed');
      expect(done.localCopy).toBe('preserved');
      expect(
        ['upload_interrupted', 'repository_unreachable'],
        JSON.stringify(done.error),
      ).toContain(done.error?.code);
      expect(await fingerprint(root), 'the source is untouched').toEqual(before);
      expect(await mastersOf('Keeps Failing')).toEqual([]);
      expect(
        sftp.files().filter((file) => file.includes(done.versionId)),
        'nothing was published',
      ).toEqual([]);
      // Once the repository is reachable again, what the failed attempts left is tidied away.
      await waitFor(
        () => !sftp.files().includes(`archives/.staging/${operation.id}.part`),
        'the staging object to be removed',
        60_000,
      );
    },
    LONG,
  );

  it(
    'cancels during the upload, keeping the source and cleaning up',
    async () => {
      const root = await makeQemuVm('Cancel Me', 96);
      const before = await fingerprint(root);
      const held = sftp.holdUploads();
      const operation = await register('Cancel Me', 'qemu', 'transfer');
      await uploading(operation.id, held);
      const cancelled = await admin.request({
        method: 'POST',
        url: `/admin/registrations/${operation.id}/cancel`,
      });
      sftp.releaseUploads();
      expect(cancelled.statusCode, cancelled.body).toBe(200);
      const done = await finished(operation.id);
      expect(done.state, JSON.stringify(done)).toBe('cancelled');
      expect(await fingerprint(root)).toEqual(before);
      expect(await mastersOf('Cancel Me')).toEqual([]);
      await waitFor(
        () => !sftp.files().includes(`archives/.staging/${operation.id}.part`),
        'the staging object to be removed',
        30_000,
      );
      expect(await readdir(join(directory, 'staging'))).toEqual([]);
    },
    LONG,
  );

  it(
    'survives an API restart during an upload, without any false success',
    async () => {
      const root = await makeQemuVm('Api Restart', 128);
      const held = sftp.holdUploads();
      const operation = await register('Api Restart', 'qemu', 'copy');
      await uploading(operation.id, held);
      await server.close();

      // The upload carries on directly to the repository, with no API at all.
      const [row] = await context.pool.execute<RowDataPacket[]>(
        'SELECT state FROM registration_operations WHERE id = ?',
        [operation.id],
      );
      expect(row[0]?.state).toBe('uploading');
      sftp.releaseUploads();
      await waitFor(
        () => sftp.files().includes(operation.archiveKey),
        'the archive to be published while the API is down',
        120_000,
      );
      expect(await mastersOf('Api Restart'), 'no API, no master').toEqual([]);

      await startServer();
      await waitFor(isOnline, 'the agent to reconnect', 60_000);
      const done = await finished(operation.id);
      expect(done.state, JSON.stringify(done)).toBe('succeeded');
      expect(await mastersOf('Api Restart')).toHaveLength(1);
      expect(existsSync(root)).toBe(true);
    },
    LONG,
  );

  it(
    'survives an agent crash during an upload: nothing is deleted, and retrying works',
    async () => {
      const root = await makeQemuVm('Agent Crash', 128);
      const before = await fingerprint(root);
      const held = sftp.holdUploads();
      const operation = await register('Agent Crash', 'qemu', 'transfer');
      await uploading(operation.id, held);
      await killAgent();
      sftp.releaseUploads();
      expect(await fingerprint(root)).toEqual(before);
      expect((await read(operation.id)).state, 'no false outcome while it is away').toBe(
        'uploading',
      );

      await startDaemon();
      const failed = await finished(operation.id);
      expect(failed.state, JSON.stringify(failed)).toBe('failed');
      expect(failed.error?.code).toBe('agent_restarted');
      expect(await fingerprint(root), 'a restart deletes nothing').toEqual(before);
      await waitFor(
        () => !sftp.files().includes(`archives/.staging/${operation.id}.part`),
        'the partial object to be removed',
        30_000,
      );

      const retry = await register('Agent Crash', 'qemu', 'copy');
      expect(retry.versionId).not.toBe(operation.versionId);
      const done = await finished(retry.id);
      expect(done.state, JSON.stringify(done)).toBe('succeeded');
      expect(await mastersOf('Agent Crash')).toHaveLength(1);
    },
    LONG,
  );

  it(
    'recovers a lost acknowledgement: a transfer finishes only once the commit is confirmed',
    async () => {
      const root = await makeQemuVm('Lost Ack', 64);
      const before = await fingerprint(root);
      const held = sftp.holdUploads();
      const operation = await register('Lost Ack', 'qemu', 'transfer');
      await uploading(operation.id, held);

      // The server goes away, the agent publishes without it, and then the agent crashes as well.
      await server.close();
      sftp.releaseUploads();
      await waitFor(
        () => sftp.files().includes(operation.archiveKey),
        'the archive to be published',
        120_000,
      );
      await new Promise((done) => setTimeout(done, 500));
      await killAgent();
      expect(await fingerprint(root), 'published, but not committed: nothing is deleted').toEqual(
        before,
      );

      // Back up. Starting the agent alone must not delete anything.
      daemon = startAgent('run');
      await new Promise((done) => setTimeout(done, 2000));
      expect(await fingerprint(root)).toEqual(before);

      await startServer();
      await waitFor(isOnline, 'the agent to reconnect', 60_000);
      const done = await finished(operation.id);
      expect(done, JSON.stringify(done)).toMatchObject({
        state: 'succeeded',
        localCopy: 'removed',
      });
      expect(existsSync(root)).toBe(false);
      expect(await mastersOf('Lost Ack')).toHaveLength(1);
    },
    LONG,
  );

  it(
    'refuses a changed host key, and keeps the source',
    async () => {
      const root = await makeQemuVm('Host Key', 4);
      const before = await fingerprint(root);

      sftp.stop();
      await sftp.start(otherHostKey);
      const operation = await register('Host Key', 'qemu', 'transfer');
      const failed = await finished(operation.id);
      expect(failed.state, JSON.stringify(failed)).toBe('failed');
      expect(failed.error?.code).toBe('host_key_changed');
      expect(failed.error?.message).toContain(fingerprintOf(otherHostKey));
      expect(await fingerprint(root)).toEqual(before);
      expect(sftp.files(), 'nothing was sent to the impostor').toEqual([]);

      await admin.request({
        method: 'POST',
        url: `/admin/repositories/${repositoryId}/agents/${agentId}/health-check`,
      });
      const summary = await waitFor(async () => {
        const { repositories } = repositoryListResponseSchema.parse(
          (await admin.get('/admin/repositories')).json(),
        );
        return repositories[0]?.agents[0]?.checkInProgress === false ? repositories[0] : null;
      }, 'the health check');
      expect(summary.status).toBe('failing');
      expect(summary.agents[0]?.errorCode).toBe('host_key_changed');

      sftp.stop();
      await sftp.start();
    },
    LONG,
  );

  /** `emucat-agent import-ova`, as an administrator runs it: standard output and error kept apart. */
  async function importOva(
    ...args: string[]
  ): Promise<{ code: number | null; stdout: string; stderr: string }> {
    const child = spawn(AGENT_BINARY, ['--config', configPath, 'import-ova', ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += String(chunk);
      allOutput.push(String(chunk));
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += String(chunk);
      allOutput.push(String(chunk));
    });
    const code = await new Promise<number | null>((done) =>
      child.on('close', (exit) => done(exit)),
    );
    return { code, stdout, stderr };
  }

  async function versionsOf(vmName: string): Promise<RowDataPacket[]> {
    const [rows] = await context.pool.execute<RowDataPacket[]>(
      "SELECT * FROM vm_versions WHERE emulator_type = 'virtualbox' AND vm_name = ?",
      [vmName],
    );
    return rows;
  }

  it(
    'imports an OVA from the command line straight into the repository, byte for byte, as a new master',
    async () => {
      const before = sftp.files();
      const folder = join(directory, 'OVA esportati — Ελληνικά');
      await mkdir(folder, { recursive: true });
      const ova = makeOva('Imported', 12);
      const file = join(folder, 'Imported VM 1.ova');
      await writeFile(file, ova);
      const sha256 = createHash('sha256').update(ova).digest('hex');

      // A dry run checks everything and changes nothing.
      const dry = await importOva('--file', file, '--name', 'OVA Import', '--dry-run', '--json');
      expect(dry.code, dry.stdout + dry.stderr).toBe(0);
      expect(JSON.parse(dry.stdout)).toMatchObject({
        status: 'dry_run',
        sha256,
        sizeBytes: ova.length,
        repositoryId,
      });
      expect(sftp.files()).toEqual(before);
      expect(await versionsOf('OVA Import')).toEqual([]);

      const result = await importOva(
        '--file',
        file,
        '--name',
        'OVA Import',
        '--description',
        'Imported from an existing OVA',
        '--json',
      );
      expect(result.code, result.stdout + result.stderr).toBe(0);
      const report = JSON.parse(result.stdout) as {
        status: string;
        sha256: string;
        operationId: string;
        versionId: string;
        archiveKey: string;
      };
      expect(report).toMatchObject({ status: 'completed', sha256, emulatorType: 'virtualbox' });
      expect(report.archiveKey).toMatch(
        new RegExp(`^archives/virtualbox/[^/]+/${report.versionId}\\.ova$`),
      );

      // Exactly the file's bytes, at the issued key, and nothing else added or left in staging.
      expect(sftp.files().sort()).toEqual([...before, report.archiveKey].sort());
      const stored = sftp.exec(`sha256sum '/srv/sftp/repo/${report.archiveKey}'`).split(' ')[0];
      expect(stored).toBe(sha256);
      expect(sftp.exec(`stat -c %s '/srv/sftp/repo/${report.archiveKey}'`)).toBe(
        String(ova.length),
      );
      expect(
        createHash('sha256')
          .update(await readFile(file))
          .digest('hex'),
        'the file is untouched',
      ).toBe(sha256);

      // One master and nothing else: no snapshot, no VirtualBox machine, no copy on any agent.
      const versions = await versionsOf('OVA Import');
      expect(versions).toHaveLength(1);
      expect(versions[0]).toMatchObject({
        id: report.versionId,
        kind: 'master',
        parent_version_id: null,
        archive_key: report.archiveKey,
        archive_sha256: sha256,
        repository_id: repositoryId,
        created_by_agent_id: agentId,
      });
      expect(Number(versions[0]?.archive_size_bytes)).toBe(ova.length);
      const [machines] = await context.pool.execute<RowDataPacket[]>(
        "SELECT description FROM virtual_machines WHERE emulator_type = 'virtualbox' AND vm_name = 'OVA Import'",
      );
      expect(machines).toEqual([{ description: 'Imported from an existing OVA' }]);
      const [sources] = await context.pool.execute<RowDataPacket[]>(
        "SELECT * FROM virtualbox_sources WHERE vm_name = 'OVA Import'",
      );
      expect(sources).toEqual([]);

      // The running agent's next sync does not take the import for an operation it lost.
      const operation = await read(report.operationId);
      expect(operation).toMatchObject({ mode: 'import', state: 'succeeded' });
      await new Promise((done) => setTimeout(done, 1500));
      expect(await read(report.operationId)).toMatchObject({ state: 'succeeded' });
      expect(await isOnline()).toBe(true);

      // An existing VM is never replaced, whatever the case of its name.
      const again = await importOva('--file', file, '--name', 'ova import', '--json');
      expect(again.code, again.stdout + again.stderr).toBe(5);
      expect(JSON.parse(again.stdout)).toMatchObject({
        status: 'failed',
        exitCode: 5,
        error: { code: 'vm_already_registered' },
      });
      expect(sftp.files().sort()).toEqual([...before, report.archiveKey].sort());
      expect(await versionsOf('OVA Import')).toHaveLength(1);
    },
    LONG,
  );

  it(
    'imports with the agent stopped, and refuses an archive that is not an OVA',
    async () => {
      await killAgent();
      try {
        const before = sftp.files();
        const ova = makeOva('Offline', 2);
        const file = join(directory, 'offline.ova');
        await writeFile(file, ova);
        const result = await importOva('--file', file, '--name', 'OVA Offline');
        expect(result.code, result.stdout + result.stderr).toBe(0);
        expect(result.stdout).toContain('Import completed successfully.');
        expect(result.stdout).toContain('Uploading');
        const versions = await versionsOf('OVA Offline');
        expect(versions).toHaveLength(1);
        expect(sftp.files()).toHaveLength(before.length + 1);

        const damaged = Buffer.from(ova);
        damaged[600] = (damaged[600] as number) ^ 0xff;
        const bad = join(directory, 'damaged.ova');
        await writeFile(bad, damaged);
        const refused = await importOva('--file', bad, '--name', 'OVA Damaged', '--json');
        expect(refused.code, refused.stdout + refused.stderr).toBe(3);
        expect(await versionsOf('OVA Damaged')).toEqual([]);
        expect(sftp.files()).toHaveLength(before.length + 1);
      } finally {
        await startDaemon();
      }
    },
    LONG,
  );

  it(
    'ends a running registration when the agent is revoked, keeping the source',
    async () => {
      const root = await makeQemuVm('Revoked', 128);
      const before = await fingerprint(root);
      const held = sftp.holdUploads();
      const operation = await register('Revoked', 'qemu', 'transfer');
      await uploading(operation.id, held);
      const revoked = await admin.request({
        method: 'POST',
        url: `/admin/agents/${agentId}/revoke`,
      });
      sftp.releaseUploads();
      expect(revoked.statusCode).toBe(200);
      const failed = await finished(operation.id);
      expect(failed).toMatchObject({ state: 'failed', error: { code: 'agent_revoked' } });
      expect(await daemon.exited, 'the agent stops').toBe(1);
      expect(await fingerprint(root)).toEqual(before);
      expect(await mastersOf('Revoked')).toEqual([]);
    },
    LONG,
  );

  it('never logged a private key, a credential or a passphrase', async () => {
    const all = allOutput.join('');
    expect(all).toContain('Archive published');
    expect(all).not.toContain('PRIVATE KEY');
    const clientKey = readFileSync(join(directory, 'keys', 'client'), 'utf8');
    const secretLine = clientKey.split('\n')[1] as string;
    expect(all).not.toContain(secretLine);
    expect(all).not.toMatch(/emucat_agent_[A-Za-z0-9_-]{20}/);
    const config = readFileSync(configPath, 'utf8');
    expect(config).not.toContain('PRIVATE KEY');
    const stored = await context.pool.query<RowDataPacket[]>(
      'SELECT config, secret_ref FROM repositories',
    );
    expect(JSON.stringify(stored[0])).not.toContain('PRIVATE KEY');
  });
});

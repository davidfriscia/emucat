#!/usr/bin/env node
/**
 * Builds the NTFS reader's WebAssembly (decision 0062) reproducibly, and records its SHA-256.
 *
 *   node scripts/build-ntfs-wasm.mjs           build, then replace wasm/ntfs-reader.wasm and its recorded hash
 *   node scripts/build-ntfs-wasm.mjs --check   build, then fail unless the result is byte-for-byte the committed one
 *
 * The build always runs on Linux with the toolchain pinned in ntfs-wasm/rust-toolchain.toml and the dependencies
 * pinned in ntfs-wasm/Cargo.lock (`--locked`), with every source path remapped to a fixed prefix, so that the same
 * sources give the same bytes on any machine. On Linux with that toolchain installed it runs natively (as CI does);
 * anywhere else, or with `--docker`, it runs in the official `rust:<version>-bookworm` image. Nothing here is needed
 * at run time: the API image ships the committed artifact, and the API checks its hash before loading it.
 */
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const api = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const crate = join(api, 'ntfs-wasm');
const artifact = join(api, 'wasm', 'ntfs-reader.wasm');
const record = join(api, 'src', 'disk', 'fs', 'ntfs-artifact.ts');
const toolchain = /channel\s*=\s*"([^"]+)"/u.exec(
  readFileSync(join(crate, 'rust-toolchain.toml'), 'utf8'),
)?.[1];
if (!toolchain) throw new Error('No toolchain channel in rust-toolchain.toml');

const args = new Set(process.argv.slice(2));
const check = args.has('--check');
const LINK_FLAGS = [
  '-C',
  'link-arg=--import-memory',
  '-C',
  'link-arg=--initial-memory=2097152',
  '-C',
  'link-arg=-zstack-size=1048576',
];
const WASM = 'target/wasm32-unknown-unknown/release/emucat_ntfs_reader.wasm';

function rustflags(crateDir, cargoHome) {
  return [
    ...LINK_FLAGS,
    `--remap-path-prefix=${crateDir}=/emucat/ntfs-wasm`,
    `--remap-path-prefix=${cargoHome}=/cargo`,
  ].join('\x1f');
}

function nativeToolchain() {
  if (process.platform !== 'linux' || args.has('--docker')) return false;
  const result = spawnSync('rustc', ['--version'], { cwd: crate, encoding: 'utf8' });
  return result.status === 0 && result.stdout.startsWith(`rustc ${toolchain} `);
}

function buildNative(out) {
  const cargoHome = process.env.CARGO_HOME ?? join(process.env.HOME ?? '', '.cargo');
  execFileSync('cargo', ['build', '--release', '--locked', '--target', 'wasm32-unknown-unknown'], {
    cwd: crate,
    stdio: 'inherit',
    env: {
      ...process.env,
      CARGO_ENCODED_RUSTFLAGS: rustflags(crate, cargoHome),
      CARGO_TARGET_DIR: join(crate, 'target'),
      SOURCE_DATE_EPOCH: '0',
    },
  });
  copyFileSync(join(crate, WASM), out);
}

function buildInDocker(out) {
  const work = mkdtempSync(join(tmpdir(), 'emucat-ntfs-wasm-'));
  try {
    const script = [
      'set -eu',
      'mkdir -p /emucat/ntfs-wasm',
      'cd /src && tar --exclude=./target -cf - . | tar -C /emucat/ntfs-wasm -xf -',
      'cd /emucat/ntfs-wasm',
      'rustup target add wasm32-unknown-unknown >/dev/null',
      'cargo build --release --locked --target wasm32-unknown-unknown',
      `cp ${WASM} /out/ntfs-reader.wasm`,
    ].join('\n');
    execFileSync(
      'docker',
      [
        'run',
        '--rm',
        '-e',
        `CARGO_ENCODED_RUSTFLAGS=${rustflags('/emucat/ntfs-wasm', '/usr/local/cargo')}`,
        '-e',
        'SOURCE_DATE_EPOCH=0',
        '-v',
        `${crate}:/src:ro`,
        '-v',
        `${work}:/out`,
        `rust:${toolchain}-bookworm`,
        'bash',
        '-c',
        script,
      ],
      { stdio: 'inherit', env: { ...process.env, MSYS_NO_PATHCONV: '1' } },
    );
    copyFileSync(join(work, 'ntfs-reader.wasm'), out);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

const scratch = mkdtempSync(join(tmpdir(), 'emucat-ntfs-out-'));
try {
  const built = join(scratch, 'ntfs-reader.wasm');
  if (nativeToolchain()) buildNative(built);
  else buildInDocker(built);
  const bytes = readFileSync(built);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  // The module must validate and import exactly its memory and the host read.
  const imports = WebAssembly.Module.imports(new WebAssembly.Module(bytes))
    .map((entry) => `${entry.module}.${entry.name}:${entry.kind}`)
    .sort();
  const expected = ['env.memory:memory', 'host.read:function'];
  if (JSON.stringify(imports) !== JSON.stringify(expected)) {
    throw new Error(`Unexpected imports: ${imports.join(', ')}`);
  }
  if (check) {
    const committed = existsSync(artifact) ? readFileSync(artifact) : Buffer.alloc(0);
    const committedSha = createHash('sha256').update(committed).digest('hex');
    const recorded = /sha256: '([0-9a-f]{64})'/u.exec(readFileSync(record, 'utf8'))?.[1];
    console.log(`built     ${sha256} (${bytes.length} bytes)`);
    console.log(`committed ${committedSha} (${committed.length} bytes), recorded ${recorded}`);
    if (sha256 !== committedSha || recorded !== committedSha) {
      console.error(
        'The NTFS reader is not reproducible from its sources, or its recorded hash is stale.',
      );
      process.exit(1);
    }
    console.log('The committed NTFS reader is reproducible from its sources.');
  } else {
    mkdirSync(dirname(artifact), { recursive: true });
    mkdirSync(dirname(record), { recursive: true });
    copyFileSync(built, artifact);
    writeFileSync(
      record,
      [
        '/**',
        ' * The NTFS reader the API loads (decision 0062): its size and SHA-256, written by',
        ' * `scripts/build-ntfs-wasm.mjs` together with `wasm/ntfs-reader.wasm`. The API refuses any other file.',
        ' */',
        'export const NTFS_WASM = {',
        `  toolchain: '${toolchain}',`,
        `  sizeBytes: ${bytes.length},`,
        `  sha256: '${sha256}',`,
        '} as const;',
        '',
      ].join('\n'),
    );
    console.log(`wrote ${artifact}: ${bytes.length} bytes, sha256 ${sha256}`);
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

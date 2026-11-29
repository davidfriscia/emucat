/**
 * Reproducible builds of the API's WebAssembly modules (decisions 0062 and 0063), shared by
 * `build-ntfs-wasm.mjs` and `build-deflate-wasm.mjs`.
 *
 *   node scripts/build-<name>-wasm.mjs           build, then replace the committed artifact and its recorded hash
 *   node scripts/build-<name>-wasm.mjs --check   build, then fail unless the result is byte-for-byte the committed one
 *
 * A build always runs on Linux with the toolchain pinned in the crate's rust-toolchain.toml and the dependencies
 * pinned in its Cargo.lock (`--locked`), with every source path remapped to a fixed prefix, so that the same sources
 * give the same bytes on any machine. On Linux with that toolchain installed it runs natively (as CI does); anywhere
 * else, or with `--docker`, it runs in the official `rust:<version>-bookworm` image. Nothing here is needed at run
 * time: the API image ships the committed artifacts, and the API checks each one's hash before loading it.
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

/** Each module: its crate, its output, where its hash is recorded, and the imports it must have exactly. */
export const MODULES = {
  ntfs: {
    title: 'NTFS reader',
    crate: 'ntfs-wasm',
    output: 'emucat_ntfs_reader.wasm',
    artifact: 'ntfs-reader.wasm',
    record: join('src', 'disk', 'fs', 'ntfs-artifact.ts'),
    constant: 'NTFS_WASM',
    decision: '0062',
    linkFlags: [
      '-C',
      'link-arg=--import-memory',
      '-C',
      'link-arg=--initial-memory=2097152',
      '-C',
      'link-arg=-zstack-size=1048576',
    ],
    imports: ['env.memory:memory', 'host.read:function'],
  },
  deflate: {
    title: 'Deflate index engine',
    crate: 'deflate-wasm',
    output: 'emucat_deflate_index.wasm',
    artifact: 'deflate-index.wasm',
    record: join('src', 'disk', 'deflate', 'deflate-artifact.ts'),
    constant: 'DEFLATE_WASM',
    decision: '0063',
    linkFlags: [
      '-C',
      'link-arg=--import-memory',
      '-C',
      'link-arg=--initial-memory=4194304',
      '-C',
      'link-arg=-zstack-size=1048576',
    ],
    imports: ['env.memory:memory'],
  },
};

export function buildWasm(name, argv = process.argv.slice(2)) {
  const module = MODULES[name];
  if (!module) throw new Error(`Unknown module ${name}`);
  const crate = join(api, module.crate);
  const artifact = join(api, 'wasm', module.artifact);
  const record = join(api, module.record);
  const wasmPath = `target/wasm32-unknown-unknown/release/${module.output}`;
  const prefix = `/emucat/${module.crate}`;
  const toolchain = /channel\s*=\s*"([^"]+)"/u.exec(
    readFileSync(join(crate, 'rust-toolchain.toml'), 'utf8'),
  )?.[1];
  if (!toolchain) throw new Error('No toolchain channel in rust-toolchain.toml');
  const args = new Set(argv);
  const check = args.has('--check');

  const rustflags = (crateDir, cargoHome) =>
    [
      ...module.linkFlags,
      `--remap-path-prefix=${crateDir}=${prefix}`,
      `--remap-path-prefix=${cargoHome}=/cargo`,
    ].join('\x1f');

  const nativeToolchain = () => {
    if (process.platform !== 'linux' || args.has('--docker')) return false;
    const result = spawnSync('rustc', ['--version'], { cwd: crate, encoding: 'utf8' });
    return result.status === 0 && result.stdout.startsWith(`rustc ${toolchain} `);
  };

  const buildNative = (out) => {
    const cargoHome = process.env.CARGO_HOME ?? join(process.env.HOME ?? '', '.cargo');
    execFileSync(
      'cargo',
      ['build', '--release', '--locked', '--target', 'wasm32-unknown-unknown'],
      {
        cwd: crate,
        stdio: 'inherit',
        env: {
          ...process.env,
          CARGO_ENCODED_RUSTFLAGS: rustflags(crate, cargoHome),
          CARGO_TARGET_DIR: join(crate, 'target'),
          SOURCE_DATE_EPOCH: '0',
        },
      },
    );
    copyFileSync(join(crate, wasmPath), out);
  };

  const buildInDocker = (out) => {
    const work = mkdtempSync(join(tmpdir(), `emucat-${module.crate}-`));
    try {
      const script = [
        'set -eu',
        `mkdir -p ${prefix}`,
        `cd /src && tar --exclude=./target -cf - . | tar -C ${prefix} -xf -`,
        `cd ${prefix}`,
        'rustup target add wasm32-unknown-unknown >/dev/null',
        'cargo build --release --locked --target wasm32-unknown-unknown',
        `cp ${wasmPath} /out/${module.artifact}`,
      ].join('\n');
      execFileSync(
        'docker',
        [
          'run',
          '--rm',
          '-e',
          `CARGO_ENCODED_RUSTFLAGS=${rustflags(prefix, '/usr/local/cargo')}`,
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
      copyFileSync(join(work, module.artifact), out);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  };

  const scratch = mkdtempSync(join(tmpdir(), `emucat-${module.crate}-out-`));
  try {
    const built = join(scratch, module.artifact);
    if (nativeToolchain()) buildNative(built);
    else buildInDocker(built);
    const bytes = readFileSync(built);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    // The module must validate and import exactly what the API gives it.
    const imports = WebAssembly.Module.imports(new WebAssembly.Module(bytes))
      .map((entry) => `${entry.module}.${entry.name}:${entry.kind}`)
      .sort();
    if (JSON.stringify(imports) !== JSON.stringify([...module.imports].sort())) {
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
          `The ${module.title} is not reproducible from its sources, or its recorded hash is stale.`,
        );
        process.exit(1);
      }
      console.log(`The committed ${module.title} is reproducible from its sources.`);
    } else {
      mkdirSync(dirname(artifact), { recursive: true });
      mkdirSync(dirname(record), { recursive: true });
      copyFileSync(built, artifact);
      writeFileSync(
        record,
        [
          '/**',
          ` * The ${module.title} the API loads (decision ${module.decision}): its size and SHA-256, written by`,
          ` * \`scripts/build-${name}-wasm.mjs\` together with \`wasm/${module.artifact}\`. The API refuses any other file.`,
          ' */',
          `export const ${module.constant} = {`,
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
}

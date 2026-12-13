import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeRom } from '../dist/browser-workbench/reference-package.js';

const [fork, privateDir] = process.argv.slice(2);
assert.equal(
  process.argv.length,
  4,
  'Usage: node b5c1-prepare-nvram-fixtures.mjs PCJS PRIVATE_DIR',
);
assert(isAbsolute(fork) && isAbsolute(privateDir) && statSync(privateDir).isDirectory());
const git = (...args) => execFileSync('git', ['-C', fork, ...args], { maxBuffer: 8 * 1024 * 1024 });
const emucat = fileURLToPath(new URL('../../../', import.meta.url));
const forkRoot = git('rev-parse', '--show-toplevel').toString().trim();
for (const checkout of [emucat, forkRoot]) {
  const location = relative(checkout, privateDir);
  assert(
    isAbsolute(location) || /^\.\.(?:[\\/]|$)/.test(location),
    'Use a private directory outside both checkouts',
  );
}
const source = '7461b71afee6af4ff997d65602ef33b9d9ad28f4';
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const cga = '37527f661580e5a09710051cec67422abfadf31c61b841537a91e7f27be19304';
const definitions = {
  compaq: {
    root: 'compaq/deskpro386/cga/640kb/machine.xml',
    digest: 'b9dab88ea3768d788dbac6feaa95b29f1610291742b0fc7e8fdcab99cdb46b2f',
    media: 'COMPAQ-DIAGS-508-012988-REVK.json',
    rawSha: '8b5be3d0f2c9b0d4cf6dbd88f41a3dbf19c71896e7ec9ccf65ba8cab41224b5d',
    bios: '834ce0ae3865e1be69c81eaedf32e7d663b4927c29dcea38748659bf15da4d43',
  },
  ibm: {
    root: 'ibm/5170/cga/640kb/rev3/machine.xml',
    digest: 'ccef5f4323bb5d3f77800af5fa0df98bf801d1c5ab51d9c89c0bdb7c02e1d398',
    media: '5170-DIAG-200.json',
    rawSha: '5c23cd414fffaa4cf35e79c5c7d2edd90c7f8c3af4a8528936746888f419fe6b',
    bios: '872febf7d7034bfadf72ed1936e06600eca72456b9ded41d15b7a284de20337d',
  },
};

function decodeFloppy(name, expected) {
  const path = join(privateDir, name);
  const info = lstatSync(path);
  assert(info.isFile() && info.size < 1024 * 1024, `Invalid Diagnostics input: ${name}`);
  const { diskData } = JSON.parse(readFileSync(path, 'utf8'));
  assert.equal(diskData.length, 40);
  const raw = Buffer.alloc(368_640);
  let offset = 0;
  for (const [cylinder, heads] of diskData.entries()) {
    assert.equal(heads.length, 2);
    for (const [head, sectors] of heads.entries()) {
      assert.equal(sectors.length, 9);
      for (const [index, sector] of sectors.entries()) {
        assert.deepEqual(
          [sector.c, sector.h, sector.s, sector.l],
          [cylinder, head, index + 1, 512],
        );
        assert(Array.isArray(sector.d) && sector.d.length <= 128);
        let value = 0;
        for (let i = 0; i < 128; i++) {
          value = sector.d[i] ?? value;
          assert(Number.isInteger(value) && value >= -0x80000000 && value <= 0xffffffff);
          raw.writeInt32LE(value | 0, offset);
          offset += 4;
        }
      }
    }
  }
  assert.equal(sha(raw), expected, `Incorrect decoded Diagnostics image: ${name}`);
  return raw;
}

const cli = fileURLToPath(new URL('../dist/browser-construction/cli.js', import.meta.url));
for (const [board, entry] of Object.entries(definitions)) {
  const { definition } = JSON.parse(
    execFileSync(
      process.execPath,
      [
        cli,
        '--git',
        forkRoot,
        '--revision',
        source,
        '--compiler',
        '1.0.0',
        '--root',
        `machines/pcx86/${entry.root}`,
      ],
      { encoding: 'utf8' },
    ),
  );
  assert.equal(definition.digest, entry.digest);
  assert.equal(definition.firmware.length, 2);
  const firmware = definition.firmware.map(({ id, consumer, role, format, sourcePath }) => {
    assert(role === 'bios' || role === 'video-font');
    const original = git('show', `${source}:${sourcePath}`);
    const size = role === 'video-font' ? 8192 : board === 'compaq' ? 32768 : 65536;
    const bytes = decodeRom(original, size);
    const hash = sha(bytes);
    assert.equal(hash, role === 'bios' ? entry.bios : cga);
    return {
      use: id,
      assetId: `private-test-${role}`,
      consumer,
      role,
      format,
      sourcePath,
      sourceRevision: source,
      originalSha256: sha(original),
      decoded: { bytes: size, sha256: hash },
      data: [...bytes],
    };
  });
  const fdc = definition.components.find(({ type }) => type === 'fdc');
  const hdc = definition.components.find(({ type }) => type === 'hdc');
  const { type: driveType, chs } = hdc.slots[0].constraint;
  assert.equal(fdc.slots[0].id, 'A');
  const request = {
    definition,
    firmware,
    media: {
      floppies: fdc.slots.map(({ id }) =>
        id === 'A'
          ? {
              id: 'private-test-diagnostics',
              controller: fdc.id,
              slot: 'A',
              capacityKiB: 360,
              chs: [40, 2, 9, 512],
              readOnly: true,
              bytes: [...decodeFloppy(entry.media, entry.rawSha)],
            }
          : null,
      ),
      hardDisks: [
        {
          id: 'private-test-blank-hdd',
          controller: hdc.id,
          table: hdc.table,
          slot: 0,
          driveType,
          chs,
          bytes: chs.reduce((size, axis) => size * axis, 1),
        },
        null,
      ],
    },
  };
  writeFileSync(join(privateDir, `${board}-private-input.json`), JSON.stringify(request), {
    flag: 'wx',
    mode: 0o600,
  });
  console.log(
    `${board}: verified ${definition.digest} and ${entry.rawSha}; wrote private test input`,
  );
}

/* global window, document, location, crypto, URLSearchParams, MessageChannel, atob, TextDecoder, setTimeout, clearTimeout */
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import console from 'node:console';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import process from 'node:process';
import { URL } from 'node:url';
import { decodeRom } from '../../../apps/api/src/browser-workbench/reference-package.ts';
import { verifyBundle } from '../../../deploy/bin/browser-runtime.mjs';

const requireApi = createRequire(new URL('../../../apps/api/package.json', import.meta.url));
const { chromium } = requireApi('playwright-core');
const [archive, catalogPath, proposalPath, mediaPath, out] = process.argv.slice(2);
if (!out)
  throw new Error(
    'Usage: node probe-abi3.mjs ABI3_TAR B3_PACKAGE B55_PROPOSAL ORIGINAL_MEDIA_DIR EMPTY_OUTPUT_DIR',
  );
const json = async (path) => JSON.parse(await readFile(path, 'utf8'));
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const pin = await json(
  new URL('../../../deploy/browser-construction-runtime-pin.json', import.meta.url),
);
const files = verifyBundle(await readFile(archive), pin);
const catalog = await json(catalogPath);
const proposal = await json(proposalPath);
const disks = await Promise.all(
  [1, 2, 3, 4].map(async (i) => readFile(join(mediaPath, `COMPAQ-DOS500-REVA-DISK${i}.img`))),
);
const expected = [
  '54c370f50eec1bf16586f9e90472da5536dc2c1f3adee7242f01935531137e14',
  '79938d00ce0b2f499cc545c4bdbc4d8ddb530c384698ed54e8ef44e08dc14b28',
  '7e5bc1a5adc25e4da22ec77249444e01bf999505bb9926bcec3000de3bb98476',
  '36fe6a98e764989b3660d26096c2d326109c55205268da11000e8b25617190a1',
];
assert.deepEqual(disks.map(sha), expected);
const contentTypes = {
  'runtime.html': 'text/html',
  'pcx86.js': 'text/javascript',
  'runtime.css': 'text/css',
};
const servers = [];
async function serve(handler) {
  const server = createServer(handler);
  servers.push(server);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return `http://127.0.0.1:${server.address().port}`;
}

function fixture(root, hardDisk) {
  const definition = proposal.definitions.find(
    (row) => row.source.root === `machines/pcx86/${root}/machine.xml`,
  );
  assert(definition, root);
  const crosswalk = proposal.crosswalk.find((row) => row.definitionDigest === definition.digest);
  assert(crosswalk?.attach);
  const firmware = definition.firmware.map((use) => {
    const binding = crosswalk.assets.find((asset) => asset.binding === use.id);
    const original = Buffer.from(catalog.payloads[binding.originalSha256], 'base64');
    assert.equal(sha(original), binding.originalSha256);
    const rom = ['json', 'json5'].includes(use.format)
      ? decodeRom(original, binding.decoded.bytes)
      : original;
    assert.equal(rom.length, binding.decoded.bytes);
    assert.equal(sha(rom), binding.decoded.sha256);
    return {
      use: use.id,
      assetId: binding.assetId,
      consumer: use.consumer,
      role: use.role,
      sourcePath: use.sourcePath,
      sourceRevision: definition.source.revision,
      format: use.format,
      originalSha256: binding.originalSha256,
      decoded: binding.decoded,
      data: rom.toString('base64'),
    };
  });
  const fdc = definition.components.find((part) => part.type === 'fdc');
  const hdc = definition.components.find((part) => part.type === 'hdc');
  const constraint = hdc?.slots[0].constraint;
  const hardDisks = hdc
    ? [
        hardDisk
          ? {
              id: 'b5f-scratch-hdd',
              controller: hdc.id,
              slot: 0,
              table: hdc.table,
              driveType: constraint.type,
              chs: constraint.chs,
              length: constraint.chs.reduce((a, b) => a * b, 1),
            }
          : null,
        null,
      ]
    : [];
  return { definition, firmware, fdc, hardDisks };
}

let browser;
try {
  const app = await serve((_, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end('<!doctype html><title>B5f private probe</title>');
  });
  const origin = await serve((request, res) => {
    const name = request.url.slice(1);
    if (!Object.hasOwn(contentTypes, name)) return res.writeHead(404).end();
    res.setHeader('Content-Type', contentTypes[name]);
    res.setHeader(
      'Content-Security-Policy',
      `default-src 'none'; script-src 'self'; style-src 'self'; frame-ancestors ${app}`,
    );
    res.end(files.get(name));
  });
  browser = await chromium.launch(
    process.env.EMUCAT_BROWSER_PATH
      ? { executablePath: process.env.EMUCAT_BROWSER_PATH }
      : { channel: 'msedge' },
  );
  const page = await browser.newPage();
  await page.goto(app);
  console.log('Chromium', browser.version());
  await page.evaluate(
    ({ origin, release, profileSha256 }) => {
      window.newProbe = async () => {
        window.probe?.close();
        const session = crypto.randomUUID().replaceAll('-', '');
        const iframe = document.createElement('iframe');
        iframe.sandbox = 'allow-same-origin allow-scripts';
        iframe.src = `${origin}/runtime.html#${new URLSearchParams({ parentOrigin: location.origin, session })}`;
        const load = new Promise((resolve) =>
          iframe.addEventListener('load', resolve, { once: true }),
        );
        document.body.append(iframe);
        await load;
        const { port1, port2 } = new MessageChannel();
        const receive = (send) =>
          new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
              port1.onmessage = null;
              reject(Error('Bridge timed out'));
            }, 30_000);
            port1.onmessage = (event) => {
              clearTimeout(timer);
              port1.onmessage = null;
              resolve(event.data);
            };
            send();
          });
        const ready = await receive(() =>
          iframe.contentWindow.postMessage(
            {
              type: 'pcjs-connect',
              protocol: 3,
              adapter: 3,
              session,
              release,
              profileSha256,
            },
            origin,
            [port2],
          ),
        );
        if (ready?.type !== 'pcjs-ready' || ready.session !== session)
          throw Error('Invalid handshake');
        let id = 0;
        const inflate = ({ data, length, ...row }) => ({
          ...row,
          bytes: data
            ? Uint8Array.from(atob(data), (c) => c.charCodeAt(0)).buffer
            : new ArrayBuffer(length),
        });
        async function command(command, payload = null, transfers = []) {
          const current = ++id;
          const reply = await receive(() =>
            port1.postMessage({ id: current, session, command, payload }, transfers),
          );
          if (reply?.id !== current || reply.session !== session)
            throw Error('Bridge reply mismatch');
          return reply;
        }
        window.probe = {
          close() {
            port1.close();
            iframe.remove();
          },
          command,
          async initialize({ definition, firmware, hardDisks, fdc, initial }) {
            const assets = firmware.map(({ data, ...row }) => ({
              ...row,
              buffer: Uint8Array.from(atob(data), (c) => c.charCodeAt(0)).buffer,
            }));
            const floppies = fdc.slots.map(({ id }) =>
              initial?.slot === id ? inflate(initial) : null,
            );
            const hard = hardDisks.map((row) => row && inflate(row));
            return command(
              'initialize',
              { definition, firmware: assets, media: { floppies, hardDisks: hard } },
              [
                ...assets.map((row) => row.buffer),
                ...[...floppies, ...hard].filter(Boolean).map((row) => row.bytes),
              ],
            );
          },
          exchange(controller, slot, input) {
            const medium = input && inflate(input);
            return command('exchange', { controller, slot, medium }, medium ? [medium.bytes] : []);
          },
          async screenshot(display) {
            const result = await command('screenshot', { display });
            if (!result.ok) throw Error(JSON.stringify(result.error));
            return [...new Uint8Array(await result.result.png.arrayBuffer())];
          },
        };
      };
    },
    { origin, release: pin.release, profileSha256: pin.profile.sha256 },
  );

  const ega = fixture('compaq/deskpro386/ega/2048kb', true);
  const vga = fixture('compaq/deskpro386/vga/4096kb', true);
  const floppy = (f, slot, i) => ({
    id: `dos500a-disk-${i + 1}`,
    controller: f.fdc.id,
    slot,
    capacityKiB: 1440,
    chs: [80, 2, 18, 512],
    readOnly: true,
    data: disks[i].toString('base64'),
  });
  const reset = () => page.evaluate(() => window.newProbe());
  const init = (f, initial = null) =>
    page.evaluate((input) => window.probe.initialize(input), { ...f, initial });
  const command = (name, payload = null) =>
    page.evaluate(({ name, payload }) => window.probe.command(name, payload), { name, payload });
  const swap = (f, slot, image) =>
    page.evaluate(({ controller, slot, image }) => window.probe.exchange(controller, slot, image), {
      controller: f.fdc.id,
      slot,
      image,
    });
  const refusal = (label, response) => {
    assert.equal(response.ok, false, label);
    assert.equal(response.error.code, 'media-geometry', label);
    console.log(label, response.error.code, `terminal=${response.error.terminal}`);
  };
  const yes = (response) => {
    assert(response.ok, JSON.stringify(response.error));
    return response.result;
  };
  const snap = async (name, display) => {
    const png = Buffer.from(await page.evaluate((d) => window.probe.screenshot(d), display));
    await writeFile(join(out, `${name}.png`), png, { flag: 'wx' });
    console.log(name, sha(png));
  };
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  async function press(scan) {
    yes(await command('scan', [scan]));
    await delay(120);
    yes(await command('scan', [scan | 0x80]));
    await delay(160);
  }
  async function typeKeys(text) {
    const keys = {
      a: 0x1e,
      b: 0x30,
      c: 0x2e,
      d: 0x20,
      e: 0x12,
      f: 0x21,
      h: 0x23,
      i: 0x17,
      l: 0x26,
      m: 0x32,
      n: 0x31,
      o: 0x18,
      p: 0x19,
      r: 0x13,
      t: 0x14,
      u: 0x16,
      x: 0x2d,
      y: 0x15,
      5: 0x06,
      ' ': 0x39,
      '.': 0x34,
      '\\': 0x2b,
      ':': 0x27,
      '>': 0x34,
    };
    for (const key of text) {
      assert(keys[key], `No scan code for ${key}`);
      if (key === ':' || key === '>') yes(await command('scan', [0x2a]));
      await press(keys[key]);
      if (key === ':' || key === '>') yes(await command('scan', [0xaa]));
    }
    await press(0x1c);
  }
  await reset();
  refusal('EGA init A with Disk 1', await init(ega, floppy(ega, 'A', 0)));
  await reset();
  console.log('EGA slots', JSON.stringify(yes(await init(ega)).effective.floppy));
  console.log('EGA CMOS before guest', yes(await command('status')).cmos);
  const scratch = {
    id: 'scratch-720',
    controller: ega.fdc.id,
    slot: 'A',
    capacityKiB: 720,
    chs: [80, 2, 9, 512],
    readOnly: false,
    length: 737280,
  };
  yes(await swap(ega, 'A', scratch));
  for (const slot of ['A', 'B'])
    refusal(`EGA exchange ${slot}`, await swap(ega, slot, floppy(ega, slot, 0)));
  assert.equal(yes(await command('status')).floppies[0].selected.id, scratch.id);
  yes(await swap(ega, 'A', null));
  yes(await command('dispose'));

  await reset();
  const disk2Shell = process.env.EMUCAT_B5F_MODE === 'disk2-shell';
  const v = yes(await init(vga, floppy(vga, 'A', disk2Shell ? 1 : 0)));
  console.log('VGA slots', JSON.stringify(v.effective.floppy));
  console.log('VGA CMOS before guest', yes(await command('status')).cmos);
  for (let i = disk2Shell ? 2 : 1; i < 4; i++) {
    const inserted = yes(await swap(vga, 'B', floppy(vga, 'B', i)));
    assert.equal(inserted.status.floppies[1].selected.id, `dos500a-disk-${i + 1}`);
    yes(await swap(vga, 'B', null));
  }
  const display = v.effective.displays[0].id;
  yes(await command('display', { display }));
  yes(await command('start'));
  await delay(6000);
  await snap('vga-post', display);
  await press(0x3b);
  await delay(9500);
  await snap('vga-boot-after-f1', display);
  await delay(18000);
  await snap('vga-boot-later', display);
  if (disk2Shell) {
    await press(0x1c);
    await delay(800);
    await press(0x1c);
    await delay(800);
    await snap('vga-dos-prompt', display);
    for (const i of [1, 0, 2, 3]) {
      if (i !== 1) yes(await swap(vga, 'B', floppy(vga, 'B', i)));
      await typeKeys(`dir ${i === 1 ? 'a' : 'b'}:`);
      await delay(4500);
      await snap(`vga-after-dir-disk${i + 1}`, display);
    }
    await typeKeys('copy a:\\command.com nul');
    await delay(4000);
    await snap('vga-guest-file-read', display);
    const fat = Buffer.alloc(1474560);
    fat.set([0xeb, 0x3c, 0x90]);
    fat.set(Buffer.from('B5F LABC'), 3);
    fat.writeUInt16LE(512, 11);
    fat[13] = 1;
    fat.writeUInt16LE(1, 14);
    fat[16] = 2;
    fat.writeUInt16LE(224, 17);
    fat.writeUInt16LE(2880, 19);
    fat[21] = 0xf0;
    fat.writeUInt16LE(9, 22);
    fat.writeUInt16LE(18, 24);
    fat.writeUInt16LE(2, 26);
    fat.set([0x55, 0xaa], 510);
    for (const sector of [1, 10]) fat.set([0xf0, 0xff, 0xff], sector * 512);
    const writable = {
      ...floppy(vga, 'B', 0),
      id: 'b5f-writable-scratch',
      readOnly: false,
      data: fat.toString('base64'),
    };
    yes(await swap(vga, 'B', writable));
    await typeKeys('echo b5f>b:\\b5f.txt');
    await delay(4500);
    await typeKeys('type b:\\b5f.txt');
    await delay(4500);
    await snap('vga-guest-scratch-readback', display);
    yes(await command('stop'));
    const marker = await page.evaluate(async () => {
      const capture = await window.probe.command('capture');
      if (!capture.ok) throw Error(JSON.stringify(capture.error));
      const copy = capture.result.exports.find((row) => row.id === 'b5f-writable-scratch');
      if (!copy) throw Error('Guest did not produce a changed scratch export');
      const bytes = new Uint8Array(copy.bytes);
      const view = new DataView(copy.bytes);
      for (let at = 19 * 512; at < 33 * 512; at += 32) {
        const name = new TextDecoder().decode(bytes.subarray(at, at + 11));
        if (name !== 'B5F     TXT') continue;
        const cluster = view.getUint16(at + 26, true);
        const size = view.getUint32(at + 28, true);
        if (cluster < 2 || size < 3 || size > 512) throw Error('Unexpected marker geometry');
        const start = (33 + cluster - 2) * 512;
        return new TextDecoder().decode(bytes.subarray(start, start + size)).trim();
      }
      throw Error('Guest marker file missing from captured RAW bytes');
    });
    assert.equal(marker, 'b5f');
    console.log('VGA scratch marker verified in captured RAW bytes');
  } else {
    await press(0x1c);
    await delay(3000);
    await press(0x1c);
    await delay(3000);
    await snap('vga-welcome', display);
    yes(await swap(vga, 'B', floppy(vga, 'B', 1)));
    yes(await command('dispose'));
  }
} finally {
  await browser?.close();
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
}

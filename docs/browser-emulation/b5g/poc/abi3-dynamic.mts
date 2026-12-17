import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import {
  canonicalPcx86Construction,
  pcx86RequiredCapabilities,
  verifyPcx86Construction,
} from '../../../../packages/contracts/src/index.js';
import { evaluatePcx86Capability } from '../../../../apps/api/src/browser-construction/capability-profile.js';
import {
  compilePcx86Definition,
  PCX86_COMPILER_VERSION,
} from '../../../../apps/api/src/browser-construction/compiler.js';
import { gitPcx86Source } from '../../../../apps/api/src/browser-construction/source.js';
import { readDecodedFirmware } from '../../../../apps/api/src/browser-library/hardware/store.js';
import { verifyConstructionRuntime } from '../../../../apps/api/src/browser-workbench/construction-runtime.js';
import { decodeRom } from '../../../../apps/api/src/browser-workbench/reference-package.js';
import { verifyBundle } from '../../../../deploy/bin/browser-runtime.mjs';

const [pcjs, archivePath] = process.argv.slice(2);
assert(pcjs && archivePath, 'Pass an absolute PCjs checkout and the verified runtime archive.');
const requireApi = createRequire(new URL('../../../../apps/api/package.json', import.meta.url));
const { chromium } = requireApi('playwright-core');
const json = async (path: URL) => JSON.parse(await readFile(path, 'utf8'));
const sha = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const pin = await json(
  new URL('../../../../deploy/browser-construction-runtime-pin.json', import.meta.url),
);
const archive = await readFile(archivePath);
const files = verifyBundle(archive, pin);
const staticRuntime = await verifyConstructionRuntime(
  archive,
  pin,
  `https://runtime.example.test/${pin.archiveSha256}/runtime.html`,
  'https://app.example.test',
  'production',
);
const fixture = await json(
  new URL(
    '../../../../packages/contracts/fixtures/pcx86-construction/ibm-at-5170.json',
    import.meta.url,
  ),
);
const { definition: compiled, issues } = compilePcx86Definition(
  gitPcx86Source(pcjs, fixture.source.revision),
  fixture.source.root,
  PCX86_COMPILER_VERSION,
);
assert(compiled, JSON.stringify(issues));
const scratch = await mkdtemp(join(tmpdir(), 'emucat-b5g-'));
const originals = join(scratch, 'firmware', 'originals');
const servers: ReturnType<typeof createServer>[] = [];
let browser;
try {
  await mkdir(originals, { recursive: true });

  // Compose in the preset's stable device order; component IDs and provenance are copied.
  const { digest: expectedDigest, ...preset } = compiled;
  const selections = new Map(preset.components.map((part) => [part.id, part]));
  const independentFirmware = Buffer.alloc(4096);
  independentFirmware.set([0x55, 0xaa, 8, 0xcb]); // A synthetic x86 option ROM: RETF after its header.
  independentFirmware[independentFirmware.length - 1] =
    -independentFirmware.reduce((sum, byte) => sum + byte, 0) & 0xff;
  assert.equal(independentFirmware.reduce((sum, byte) => sum + byte, 0) % 256, 0);
  const imported = sha(independentFirmware);
  await writeFile(join(originals, imported), independentFirmware, { flag: 'wx' });
  const recorded = { size: independentFirmware.length, sha256: imported };
  await assert.rejects(
    readDecodedFirmware(scratch, recorded, { ...recorded, sha256: '0'.repeat(64) }, 'rom'),
  );
  const raw = await readDecodedFirmware(scratch, recorded, recorded, 'rom');
  const expansion = {
    id: 'romB5gSynthetic',
    consumer: 'romB5gSynthetic',
    role: 'expansion' as const,
    format: 'rom' as const,
    sourcePath: `machines/pcx86/emucat/poc/${imported}.rom`,
    originalSha256: imported,
    decoded: { bytes: raw.length, sha256: imported },
    required: true as const,
  };
  function generate(modified: boolean) {
    const components = [...selections.values()].map((part) =>
      modified && part.type === 'keyboard' ? { ...part, model: 'us101' as const } : part,
    );
    if (modified) {
      components.push(
        {
          id: 'b5gSound',
          sourcePath: preset.source.root,
          type: 'soundblaster',
          model: 'sb2',
          port: 0x220,
          irq: 7,
          dma: 1,
        },
        {
          id: expansion.id,
          sourcePath: preset.source.root,
          type: 'rom',
          role: expansion.role,
          address: 0xd0000,
          length: raw.length,
          aliases: [],
          firmware: 'fw-b5gSynthetic',
        },
      );
    }
    const body = {
      ...preset,
      components,
      capabilities: pcx86RequiredCapabilities(components),
      firmware: modified
        ? [...preset.firmware, { ...expansion, id: 'fw-b5gSynthetic' }]
        : preset.firmware,
    };
    return { ...body, digest: sha(canonicalPcx86Construction(body)) };
  }
  const base = generate(false);
  const modified = generate(true);
  assert.equal(base.digest, expectedDigest);
  assert.deepEqual(compiled, base);
  assert.deepEqual(generate(true), modified);
  assert.notEqual(modified.digest, base.digest);
  for (const definition of [base, modified]) {
    const verification = await verifyPcx86Construction(definition);
    assert(verification.ok, JSON.stringify(verification));
    const admission = await evaluatePcx86Capability(definition, staticRuntime.profile);
    assert(admission.admitted, JSON.stringify(admission));
  }
  const incompatible = structuredClone(modified);
  const overlapping = incompatible.components.find(({ id }) => id === expansion.consumer);
  assert(overlapping?.type === 'rom');
  overlapping.address = 0xf0000;
  const { digest: _stale, ...invalidBody } = incompatible;
  const rejected = await evaluatePcx86Capability(
    { ...invalidBody, digest: sha(canonicalPcx86Construction(invalidBody)) },
    staticRuntime.profile,
  );
  assert(!rejected.admitted);
  console.log('Exact ABI3 archive', pin.archiveSha256, 'profile', pin.profile.sha256);
  console.log('Equivalent preset digest', base.digest, 'modified digest', modified.digest);
  console.log('Raw option ROM independently verified', imported, 'overlap refused');

  function firmware(definition: typeof base) {
    return definition.firmware.map((use) => {
      const original =
        use.id === 'fw-b5gSynthetic'
          ? raw
          : execFileSync(
              'git',
              ['-C', pcjs, 'show', `${definition.source.revision}:${use.sourcePath}`],
              {
                maxBuffer: 8 * 1024 * 1024,
                timeout: 15_000,
                env: { ...process.env, GIT_NO_LAZY_FETCH: '1' },
              },
            );
      const rom = definition.components.find((part) => part.id === use.consumer);
      assert(rom);
      const decoded =
        use.format === 'json5'
          ? decodeRom(original, rom.type === 'rom' ? rom.length : 8192)
          : original;
      return {
        use: use.id,
        assetId: `firmware-${sha(original).slice(0, 32)}`,
        consumer: use.consumer,
        role: use.role,
        sourcePath: use.sourcePath,
        sourceRevision: definition.source.revision,
        format: use.format,
        originalSha256: sha(original),
        decoded: { bytes: decoded.length, sha256: sha(decoded) },
        data: decoded.toString('base64'),
      };
    });
  }
  const listen = async (handler: Parameters<typeof createServer>[0]) => {
    const server = createServer(handler);
    servers.push(server);
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    assert(address && typeof address !== 'string');
    return `http://127.0.0.1:${address.port}`;
  };
  const app = await listen((_request, reply) => {
    reply.setHeader('content-type', 'text/html');
    reply.end('<!doctype html><title>B5g disposable parent</title>');
  });
  const mime = new Map([
    ['runtime.html', 'text/html'],
    ['pcx86.js', 'text/javascript'],
    ['runtime.css', 'text/css'],
  ]);
  const runtime = await listen((request, reply) => {
    const name = request.url?.slice(1) ?? '';
    const type = mime.get(name);
    if (!type) return reply.writeHead(404).end();
    reply.setHeader('content-type', type);
    reply.setHeader(
      'content-security-policy',
      `default-src 'none'; script-src 'self'; style-src 'self'; frame-ancestors ${app}`,
    );
    reply.end(files.get(name));
  });
  browser = await chromium.launch(
    process.env.EMUCAT_BROWSER_PATH
      ? { executablePath: process.env.EMUCAT_BROWSER_PATH }
      : { channel: 'msedge' },
  );
  const page = await browser.newPage();
  page.on('console', (message) => {
    if (message.text().startsWith('B5g')) console.log(message.text());
  });
  page.on('pageerror', (error) => console.error(error));
  // TSX preserves inferred function names with a helper outside the serialized callback.
  await page.addInitScript({ content: 'globalThis.__name = (fn) => fn;' });
  await page.goto(app);
  console.log('Chromium', browser.version());
  const hdc = base.components.find((part) => part.type === 'hdc');
  const fdc = base.components.find((part) => part.type === 'fdc');
  assert(hdc?.slots[0]?.constraint && fdc);
  const { type: driveType, chs } = hdc.slots[0].constraint;
  assert.deepEqual(
    modified.components.find((part) => part.type === 'hdc'),
    hdc,
  );
  const disk = {
    id: 'b5g-disposable-disk',
    controller: hdc.id,
    slot: 0,
    table: hdc.table,
    driveType,
    chs,
    length: chs.reduce((length, dimension) => length * dimension, 1),
  };
  // Original synthetic boot sector: BIOS read CHS 0/0/2; write 35 47 on first boot,
  // or write 52 32 to CHS 0/0/3 only if the previous boot's marker was read.
  const boot = Buffer.from(
    'fa31c08ed88ec08ed0bc007cfb' +
      'bb0006b80102b90200ba8000cd137221' +
      '813e000635477408c70600063547eb09' +
      'b90300c70600065232b80103ba8000cd13f4ebfd',
    'hex',
  );
  const result = await page.evaluate(
    async ({ runtime, release, profileSha256, scenarios, disk, floppySlots, boot }) => {
      const { length, ...diskIdentity } = disk;
      const bytes = new Uint8Array(length);
      bytes.set(boot);
      bytes.set([0x55, 0xaa], 510);
      let diskBytes = bytes.buffer;
      const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      const output = [];
      for (const { definition, firmware, keyboard, marker, offset } of scenarios) {
        const session = crypto.randomUUID().replaceAll('-', '');
        const frame = document.createElement('iframe');
        frame.sandbox.add('allow-scripts', 'allow-same-origin');
        frame.src = `${runtime}/runtime.html#${new URLSearchParams({ parentOrigin: location.origin, session })}`;
        const loaded = new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(Error('Runtime frame did not load')), 10000);
          frame.onload = () => {
            clearTimeout(timer);
            resolve(undefined);
          };
        });
        document.body.append(frame);
        await loaded;
        const { port1, port2 } = new MessageChannel();
        const exchange = (step: string, send: () => void) =>
          new Promise((resolve, reject) => {
            const timer = setTimeout(
              () => reject(Error(`ABI3 ${keyboard} ${step} timed out`)),
              30000,
            );
            port1.onmessage = ({ data }) => {
              clearTimeout(timer);
              resolve(data);
            };
            send();
          });
        try {
          const ready = await exchange('connect', () =>
            frame.contentWindow!.postMessage(
              { type: 'pcjs-connect', protocol: 3, adapter: 3, session, release, profileSha256 },
              runtime,
              [port2],
            ),
          );
          if (ready.type !== 'pcjs-ready' || ready.session !== session)
            throw Error('Wrong ABI3 handshake');
          let sequence = 0;
          const command = async (
            command: string,
            payload = null,
            transfers: ArrayBuffer[] = [],
          ) => {
            const id = ++sequence;
            const reply = await exchange(command, () =>
              port1.postMessage({ id, session, command, payload }, transfers),
            );
            if (!reply.ok || reply.session !== session || reply.id !== id)
              throw Error(`${command}: ${JSON.stringify(reply.error ?? reply)}`);
            return reply.result;
          };
          const assets = firmware.map(({ data, ...row }) => ({
            ...row,
            buffer: Uint8Array.from(atob(data), (c) => c.charCodeAt(0)).buffer,
          }));
          const initialized = await command(
            'initialize',
            {
              definition,
              firmware: assets,
              media: {
                floppies: Array(floppySlots).fill(null),
                hardDisks: [{ ...diskIdentity, bytes: diskBytes }, null],
              },
            },
            [...assets.map(({ buffer }) => buffer), diskBytes],
          );
          if (
            initialized.definitionDigest !== definition.digest ||
            initialized.effective.keyboard.model !== keyboard
          )
            throw Error('Unexpected effective construction or keyboard');
          if (
            keyboard === 'us101' &&
            (initialized.effective.soundblaster?.port !== 0x220 ||
              !initialized.effective.roms.some(
                ({ id, address }) => id === 'romB5gSynthetic' && address === 0xd0000,
              ))
          )
            throw Error('Synthetic ROM mapping or SB2 missing from effective configuration');
          await command('start');
          // An AT without retained CMOS may pause at POST. F1 continues without editing CMOS.
          for (let i = 0; i < 3; i++) {
            await delay(5000);
            await command('scan', [0x3b]);
            await command('scan', [0xbb]);
          }
          await command('stop');
          const captured = await command('capture');
          if (captured.state !== 'disposed')
            throw Error('Capture did not terminate the ABI3 instance');
          const image = captured.exports.find(({ id }) => id === disk.id);
          if (!image) throw Error(`Missing guest HDD export for ${keyboard}`);
          const actual = new Uint8Array(image.bytes).slice(offset, offset + 2).join(',');
          if (actual !== marker) throw Error(`Wrong guest marker for ${keyboard}: ${actual}`);
          if (offset === 512 && new Uint8Array(image.bytes).slice(1024, 1026).some(Boolean))
            throw Error('Second boot marker already present in the first export');
          if (offset === 1024 && new Uint8Array(image.bytes).slice(512, 514).join(',') !== '53,71')
            throw Error('The previous marker was not preserved');
          diskBytes = image.bytes;
          output.push({ keyboard, marker: actual, offset, bytes: diskBytes.byteLength });
          console.log('B5g captured', keyboard, offset, actual);
        } finally {
          port1.close();
          frame.remove();
        }
      }
      return output;
    },
    {
      runtime,
      release: pin.release,
      profileSha256: pin.profile.sha256,
      disk,
      floppySlots: fdc.slots.length,
      boot: [...boot],
      scenarios: [
        {
          definition: base,
          firmware: firmware(base),
          keyboard: 'us84',
          marker: '53,71',
          offset: 512,
        },
        {
          definition: modified,
          firmware: firmware(modified),
          keyboard: 'us101',
          marker: '82,50',
          offset: 1024,
        },
      ],
    },
  );
  console.log('Cold boot captures', JSON.stringify(result));
} finally {
  await browser?.close();
  await Promise.all(
    servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
  await rm(scratch, { recursive: true, force: true });
}

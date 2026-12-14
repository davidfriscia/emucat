import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import console from 'node:console';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import process from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';
import { URL } from 'node:url';

const requireApi = createRequire(new URL('../../../apps/api/package.json', import.meta.url));
const { chromium } = requireApi('playwright-core');
const [repo, revision, original, out, publicBundle] = process.argv.slice(2);
if (!out)
  throw Error(
    'Usage: node probe-stock.mjs PCJS_REPO COMMIT DISK1 EMPTY_OUTPUT_DIR [HASH_PINNED_2.32_JS]',
  );
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const git = (path) => execFileSync('git', ['-C', repo, 'show', `${revision}:${path}`]);
const image = await readFile(original);
assert.equal(sha(image), '54c370f50eec1bf16586f9e90472da5536dc2c1f3adee7242f01935531137e14');
const engine = publicBundle
  ? await readFile(publicBundle)
  : git('machines/pcx86/releases/2.30/pcx86.js');
if (publicBundle)
  assert(
    [
      'b7cb4d071844b8594ea2e9a5258f5d60fee7f45aa51cd9f3ebac924d830aa7c1',
      'afa12473145f7f71ca7aa5150f234b4b0154b5f5a3e12bbf5c8d2474f8cfec90',
    ].includes(sha(engine)),
    'Unknown public code bytes; do not silently substitute another build',
  );
const root = 'machines/pcx86/compaq/deskpro386/ega/2048kb/machine.xml';
const resources = [
  root,
  'machines/pcx86/xsl/components.xsl',
  'machines/pcx86/xsl/common.xsl',
  'machines/pcx86/xsl/machine.xsl',
  'machines/pcx86/ibm/fdc/library.xml',
  'machines/pcx86/ibm/hdc/47mb/unformatted-at5.xml',
  'machines/pcx86/ibm/keyboard/us84-softkeys.xml',
  'machines/pcx86/ibm/video/ega/1984-09-13/ibm-ega-5154-128k-autolockfs.xml',
  'machines/pcx86/ibm/video/ega/1984-09-13/IBM-EGA.json5',
  'machines/pcx86/compaq/deskpro386/rom/1986-08-19/1986-08-19.json5',
];
const files = new Map(
  resources.map((path) => [
    `/${path}`,
    { type: /\.(xml|xsl)$/.test(path) ? 'application/xml' : 'text/plain', bytes: git(path) },
  ]),
);
files.set('/runtime.js', { type: 'text/javascript', bytes: engine });
files.set('/b5f-disk1.img', { type: 'application/octet-stream', bytes: image });
files.set('/empty.json', { type: 'application/json', bytes: '{}' });
files.set('/', {
  type: 'text/html',
  bytes: `<!doctype html><meta charset="utf-8">
<div id="deskpro386"></div><script src="/runtime.js"></script><script>
embedPCx86('deskpro386','/${root}','/machines/pcx86/xsl/components.xsl',
  '{diskettes:"/empty.json",autoMount:{A:{name:"B5f Disk 1",path:"/b5f-disk1.img"}},autoStart:true}');
</script>`,
});
const server = createServer((request, response) => {
  const path = new URL(request.url, 'http://127.0.0.1').pathname;
  const file = files.get(path);
  if (!file) return response.writeHead(404).end();
  response.setHeader(
    'Content-Security-Policy',
    "default-src 'none'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:",
  );
  response.setHeader('Content-Type', file.type);
  if (path === '/b5f-disk1.img') console.log('Served exact local Disk 1 over loopback');
  response.end(file.bytes);
});
let browser;
try {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch(
    process.env.EMUCAT_BROWSER_PATH
      ? { executablePath: process.env.EMUCAT_BROWSER_PATH }
      : { channel: 'msedge' },
  );
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.route('**/*', (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  );
  page.on('pageerror', (error) => console.log('Page error:', error.message));
  page.on('response', (res) => {
    if (!res.ok()) console.log(res.status(), new URL(res.url()).pathname);
  });
  page.on('dialog', (dialog) => {
    console.log('PCjs dialog:', dialog.message());
    void dialog.dismiss();
  });
  await page.goto(origin);
  const canvas = page.locator('#deskpro386 canvas').first();
  await canvas.waitFor({ timeout: 15000 });
  await delay(9000);
  await canvas.screenshot({ path: join(out, 'stock-before-f1.png') });
  await canvas.click();
  await page.keyboard.press('F1', { delay: 120 });
  await delay(22000);
  await canvas.screenshot({ path: join(out, 'stock-after-f1.png') });
  console.log('Stock engine SHA-256', sha(engine));
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
}

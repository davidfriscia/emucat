import { execFile, execFileSync } from 'node:child_process';
import { createHash, randomUUID, X509Certificate } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { get } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { chromium, type Page } from 'playwright-core';
import { expect, vi } from 'vitest';

const image = 'nginxinc/nginx-unprivileged:1.28.0-alpine';
const configTemplate = new URL(
  '../../../deploy/nginx/browser-runtime.conf.template',
  import.meta.url,
);

export async function bundleAbi3Transport(outDir: string) {
  await promisify(execFile)(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      `import { build } from 'vite';
       await build({
         configFile: false,
         logLevel: 'error',
         build: {
           lib: {
             entry: 'src/workbench/pcx86-abi3-transport.ts',
             name: 'previewTransport',
             formats: ['iife'],
             fileName: () => 'transport.js',
           },
           outDir: process.argv[1],
           emptyOutDir: false,
         },
       });`,
      outDir,
    ],
    { cwd: fileURLToPath(new URL('../../web/', import.meta.url)), timeout: 30_000 },
  );
  return readFile(join(outDir, 'transport.js'));
}

export async function readLocalRuntimeTls() {
  const certPath = process.env.EMUCAT_E2E_TLS_CERT;
  const keyPath = process.env.EMUCAT_E2E_TLS_KEY;
  if (!certPath || !keyPath) throw new Error('Supply the local test TLS certificate and key');
  const cert = await readFile(certPath);
  const key = await readFile(keyPath);
  const spki = new X509Certificate(cert).publicKey.export({ type: 'spki', format: 'der' });
  return { certPath, keyPath, cert, key, spki: createHash('sha256').update(spki).digest('base64') };
}

type LocalRuntimeTls = Awaited<ReturnType<typeof readLocalRuntimeTls>>;

function docker(...args: string[]): string {
  return execFileSync('docker', args, { encoding: 'utf8', timeout: 30_000 }).trim();
}

export function launchChromium(tls?: LocalRuntimeTls) {
  const executablePath = process.env.EMUCAT_BROWSER_PATH;
  const args = tls ? [`--ignore-certificate-errors-spki-list=${tls.spki}`] : undefined;
  return executablePath
    ? chromium.launch({ executablePath, args })
    : chromium
        .launch({ channel: 'msedge', args })
        .catch(() => chromium.launch({ channel: 'chrome', args }));
}

export async function expectRunningDisplayContinuity(page: Page) {
  const screen = page.getByRole('region', { name: 'Display', exact: true });
  const video = screen.getByRole('application', { name: 'Guest display' });
  const frame = screen.locator('iframe[title="PCx86 guest display"]');
  const size = screen.getByLabel('Size');
  const source = await frame.getAttribute('src');
  await frame.evaluate((node) => (node.dataset.sessionProbe = 'live'));
  const taskbar = page.locator('.wb-taskbar');
  const control = taskbar.getByRole('button', { name: 'Machine Control', exact: true });
  const display = taskbar.getByRole('button', { name: 'Display', exact: true });
  await control.press('Enter');
  expect(await control.getAttribute('aria-pressed')).toBe('true');
  expect(await screen.getAttribute('data-active')).toBe('false');
  await display.press('Enter');
  expect(await display.getAttribute('aria-pressed')).toBe('true');
  expect(await screen.getAttribute('data-active')).toBe('true');
  expect(await frame.getAttribute('src')).toBe(source);
  expect(await frame.getAttribute('data-session-probe')).toBe('live');
  expect(await video.boundingBox()).toMatchObject({ width: 640, height: 480 });
  await size.selectOption('480');
  expect(await video.boundingBox()).toMatchObject({ width: 480, height: 360 });
  await screen.getByRole('button', { name: 'Fullscreen', exact: true }).click();
  await expect.poll(() => video.boundingBox()).toMatchObject({ width: 1200, height: 900 });
  await page.evaluate('document.exitFullscreen()');
  await expect.poll(() => video.boundingBox()).toMatchObject({ width: 480, height: 360 });
  await size.selectOption('Default');
  expect(await video.boundingBox()).toMatchObject({ width: 640, height: 480 });
  expect(await frame.getAttribute('src')).toBe(source);
  expect(await frame.getAttribute('data-session-probe')).toBe('live');
  expect(await page.getByLabel('Machine state').textContent()).toBe('Running');
}

/** Use the deployed allowlist and CSP on a dedicated loopback hostname. */
export async function startRuntimeOrigin(
  staticDir: string,
  appOrigin: string,
  digest: string,
  protocol: 1 | 2 | 3 = 1,
  tls?: LocalRuntimeTls,
) {
  const host = '127.0.0.1';
  const container = `emucat-runtime-origin-${randomUUID()}`;
  const work = await mkdtemp(join(tmpdir(), 'emucat-runtime-origin-'));
  let started = false;
  const close = async () => {
    try {
      if (started) docker('rm', '-f', container);
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  };
  try {
    let config = (await readFile(configTemplate, 'utf8'))
      .replaceAll('@RUNTIME_HOST@', host)
      .replaceAll('@APP_ORIGIN@', appOrigin)
      .replaceAll('@LEGACY_RUNTIME_MODULE@', protocol === 3 ? '' : '|runtime\\.mjs')
      .replaceAll('@DIGEST@', digest);
    if (tls)
      config = config
        .replace(
          'http {',
          'http {\n ssl_certificate /run/runtime-cert.pem;\n ssl_certificate_key /run/runtime-key.pem;',
        )
        .replaceAll('listen 8080;', 'listen 8080 ssl;');
    const configPath = join(work, 'runtime.conf');
    await writeFile(configPath, config);
    docker(
      'run',
      '--detach',
      '--name',
      container,
      '--publish',
      `${host}::8080`,
      '--read-only',
      '--user',
      '101:101',
      '--security-opt',
      'no-new-privileges:true',
      '--cap-drop',
      'ALL',
      '--tmpfs',
      '/tmp:size=8m,uid=101,gid=101,mode=0700',
      '--mount',
      `type=bind,source=${configPath},target=/etc/nginx/browser-runtime.conf,readonly`,
      '--mount',
      `type=bind,source=${staticDir},target=/runtime,readonly`,
      ...(tls
        ? [
            '--mount',
            `type=bind,source=${tls.certPath},target=/run/runtime-cert.pem,readonly`,
            '--mount',
            `type=bind,source=${tls.keyPath},target=/run/runtime-key.pem,readonly`,
          ]
        : []),
      '--entrypoint',
      'nginx',
      image,
      '-c',
      '/etc/nginx/browser-runtime.conf',
      '-g',
      'daemon off;',
    );
    started = true;
    const mapping = docker('port', container, '8080/tcp');
    expect(mapping).toMatch(/^127\.0\.0\.1:\d+$/);
    const origin = `${tls ? 'https' : 'http'}://${mapping}`;
    const url = `${origin}/${digest}/runtime.html`;
    await vi.waitFor(
      async () => {
        if (tls) {
          const status = await new Promise<number | undefined>((resolve, reject) => {
            const request = get(url, { ca: tls.cert, timeout: 3_000 }, (response) => {
              response.on('error', reject);
              response.on('end', () => resolve(response.statusCode));
              response.resume();
            });
            request.on('error', reject);
            request.on('timeout', () => request.destroy(new Error('Runtime readiness timeout')));
          });
          expect(status).toBe(200);
          return;
        }
        const response = await fetch(url);
        expect(response.status).toBe(200);
        await response.arrayBuffer();
      },
      { timeout: 8_000 },
    );
    return { origin, url, close };
  } catch (error) {
    await close();
    throw error;
  }
}

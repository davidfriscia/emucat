import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { launchChromium, startRuntimeOrigin } from './runtime-origin.js';

const digest = 'a'.repeat(64);
async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a TCP listener');
  return address.port;
}

it.skipIf(process.env.EMUCAT_RUNTIME_ORIGIN_E2E !== '1')(
  'enforces the production runtime vhost allowlist, CSP, frame ancestor, and cookie boundary in Chromium',
  async () => {
    const staticDir = await mkdtemp(join(tmpdir(), 'emucat-runtime-static-'));
    let runtimeUrl = '';
    const app = createServer((_request, response) => {
      response.setHeader('Content-Type', 'text/html; charset=UTF-8');
      response.setHeader('Referrer-Policy', 'same-origin');
      response.setHeader(
        'Set-Cookie',
        'emucat_test_session=app-only; HttpOnly; SameSite=Strict; Path=/',
      );
      response.end(
        `<iframe title="Runtime" src="${runtimeUrl}" sandbox="allow-scripts allow-same-origin" referrerpolicy="origin"></iframe>`,
      );
    });
    let runtime: Awaited<ReturnType<typeof startRuntimeOrigin>> | undefined;
    let browser: Awaited<ReturnType<typeof launchChromium>> | undefined;
    try {
      const appPort = await listen(app);
      const appOrigin = `http://localhost:${appPort}`;
      const unapprovedOrigin = `http://127.0.0.1:${appPort}`;
      await Promise.all([
        writeFile(
          join(staticDir, 'runtime.html'),
          '<!doctype html><body><script type="module" src="./runtime.mjs"></script></body>',
        ),
        writeFile(
          join(staticDir, 'runtime.mjs'),
          `try {
             await fetch('/api/v1/auth/session');
             document.body.dataset.network = 'allowed';
           } catch {
             document.body.dataset.network = 'blocked';
           }
           document.body.dataset.parentReferrer = document.referrer;`,
        ),
        writeFile(join(staticDir, 'unlisted.txt'), 'must not be served\n'),
      ]);
      runtime = await startRuntimeOrigin(staticDir, appOrigin, digest);
      runtimeUrl = runtime.url;
      for (const path of [
        '/api/v1/auth/session',
        '/browser-media/firmware/bios',
        '/runtime.html',
        `/${digest}/unlisted.txt`,
      ]) {
        expect((await fetch(`${runtime.origin}${path}`)).status, path).toBe(404);
      }
      expect((await fetch(runtimeUrl, { method: 'POST' })).status).toBe(403);

      browser = await launchChromium();
      const approved = await browser.newPage();
      const frameRequest = approved.waitForRequest(runtimeUrl);
      await approved.goto(appOrigin);
      const body = approved.frameLocator('iframe').locator('body[data-network]');
      await body.waitFor({ state: 'attached', timeout: 8_000 });
      expect(await body.getAttribute('data-network')).toBe('blocked');
      expect(await body.getAttribute('data-parent-referrer')).toBe(`${appOrigin}/`);
      expect((await (await frameRequest).allHeaders()).cookie).toBeUndefined();
      expect(
        (await approved.context().cookies(appOrigin)).find(
          ({ name }) => name === 'emucat_test_session',
        ),
      ).toBeDefined();

      const denied = await browser.newPage();
      const refusal = denied.waitForEvent('console', {
        predicate: (message) => message.text().includes('frame-ancestors'),
        timeout: 8_000,
      });
      await denied.goto(unapprovedOrigin);
      await refusal;
      expect(await denied.frameLocator('iframe').locator('body[data-network]').count()).toBe(0);
    } finally {
      try {
        await browser?.close();
      } finally {
        try {
          await runtime?.close();
        } finally {
          app.close();
          await rm(staticDir, { recursive: true, force: true });
        }
      }
    }
  },
);

import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import wire from '../../../deploy/test/fixtures/pcx86-abi3/fixtures.json' with { type: 'json' };
import expectedInitialization from '../../../deploy/test/fixtures/pcx86-abi3/effective.example.json' with { type: 'json' };
import examplePin from '../../../deploy/test/fixtures/pcx86-abi3/preview-pin.example.json' with { type: 'json' };
import definition from '../../../packages/contracts/fixtures/pcx86-construction/ibm-pc-5150.json' with { type: 'json' };
import { launchChromium, startRuntimeOrigin } from './runtime-origin.js';

interface PreviewFrame {
  sandbox: { add(...tokens: string[]): void };
  referrerPolicy: string;
  tabIndex: number;
  src: string;
  contentWindow: { postMessage(message: unknown, origin: string, ports: object[]): void } | null;
  addEventListener(event: 'load', listener: () => void, options: { once: boolean }): void;
  remove(): void;
}

declare const document: {
  createElement(tag: 'iframe'): PreviewFrame;
  body: { append(frame: PreviewFrame): void };
};
declare const location: { origin: string };
declare const MessageChannel: new () => {
  port1: {
    onmessage: (event: { data: unknown; ports: readonly object[] }) => void;
    postMessage(message: unknown, buffers: ArrayBuffer[]): void;
    close(): void;
  };
  port2: object;
};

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

const previewArchive = process.env.EMUCAT_ABI3_PREVIEW_ARCHIVE;
it.skipIf(!previewArchive)(
  'serves the authenticated ABI 3 preview on the isolated Nginx origin and constructs a native synthetic machine',
  async () => {
    const staticDir = await mkdtemp(join(tmpdir(), 'emucat-abi3-static-'));
    const app = createServer((_request, response) => {
      response.setHeader('Content-Type', 'text/html; charset=UTF-8');
      response.end('<!doctype html><title>ABI 3 preview integration fixture</title>');
    });
    let runtime: Awaited<ReturnType<typeof startRuntimeOrigin>> | undefined;
    let browser: Awaited<ReturnType<typeof launchChromium>> | undefined;
    try {
      const verifierPath = new URL('../../../deploy/bin/browser-runtime.mjs', import.meta.url);
      const {
        verifyPreviewBundle,
      }: {
        verifyPreviewBundle: (archive: Buffer, pin: object) => Map<string, Buffer>;
      } = await import(verifierPath.href);
      const { archive: asset, manifest, runtimeOrigin, ...identity } = examplePin;
      expect(manifest).toBe('./manifest.example.json');
      expect(runtimeOrigin).toBe('https://runtime.example.invalid');
      const entries = verifyPreviewBundle(await readFile(previewArchive!), {
        ...identity,
        asset,
        engine: 'pcx86',
      });
      await chmod(staticDir, 0o755);
      for (const [name, bytes] of entries)
        await writeFile(join(staticDir, name), bytes, { mode: 0o644 });
      const appOrigin = `http://localhost:${await listen(app)}`;
      runtime = await startRuntimeOrigin(staticDir, appOrigin, identity.archiveSha256, 3);
      expect((await fetch(`${runtime.origin}/${identity.archiveSha256}/runtime.mjs`)).status).toBe(
        404,
      );
      expect((await fetch(`${runtime.origin}/api/v1/auth/session`)).status).toBe(404);
      const script = await fetch(`${runtime.origin}/${identity.archiveSha256}/pcx86.js`);
      expect(script.status).toBe(200);
      expect(script.headers.get('content-type')).toMatch(/^text\/javascript\b/);
      expect(script.headers.get('x-content-type-options')).toBe('nosniff');
      await script.arrayBuffer();

      browser = await launchChromium();
      const page = await browser.newPage();
      await page.goto(appOrigin);
      const actual = await page.evaluate(
        async ({ url, origin, fixture, definition }) => {
          const session = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
            byte.toString(16).padStart(2, '0'),
          ).join('');
          const channel = new MessageChannel();
          const frame = document.createElement('iframe');
          frame.sandbox.add('allow-scripts', 'allow-same-origin');
          frame.referrerPolicy = 'origin';
          frame.tabIndex = -1;
          frame.src = `${url}#${new URLSearchParams({ parentOrigin: location.origin, session })}`;
          function reply() {
            return new Promise<unknown>((resolve, reject) => {
              const timeout = setTimeout(() => reject(new Error('Preview reply timed out')), 8_000);
              channel.port1.onmessage = (event) => {
                clearTimeout(timeout);
                if (event.ports.length)
                  reject(new Error('Unexpected MessagePort in preview reply'));
                else resolve(event.data);
              };
            });
          }
          let id = 0;
          const call = (command: string, payload: unknown = null, buffers: ArrayBuffer[] = []) => {
            const response = reply();
            channel.port1.postMessage({ id: ++id, session, command, payload }, buffers);
            return response;
          };
          try {
            const readiness = reply();
            frame.addEventListener(
              'load',
              () => {
                frame.contentWindow?.postMessage({ ...fixture.pairing, session }, origin, [
                  channel.port2,
                ]);
              },
              { once: true },
            );
            document.body.append(frame);
            const ready = await readiness;
            const status = await call('status');
            const firmware = fixture.initializeExample.firmware.map(
              ({ bufferFixture, ...asset }) => {
                const bytes = new Uint8Array(asset.decoded.bytes);
                if (bufferFixture === 'reset-loop') bytes.set([0xeb, 0xfe], bytes.length - 16);
                else if (bufferFixture !== 'zero')
                  throw new Error('Unsupported synthetic firmware fixture');
                return { ...asset, buffer: bytes.buffer };
              },
            );
            const initialization = await call(
              'initialize',
              { definition, firmware, media: fixture.initializeExample.media },
              firmware.map(({ buffer }) => buffer),
            );
            const start = await call('start');
            const stop = await call('stop');
            const capture = await call('capture');
            return { session, ready, status, initialization, start, stop, capture };
          } finally {
            channel.port1.close();
            frame.remove();
          }
        },
        { url: runtime.url, origin: runtime.origin, fixture: wire, definition },
      );
      const { session } = actual;
      expect(actual.ready).toEqual({ ...wire.ready, session });
      expect(actual.status).toEqual({ ...wire.transportStatusReply, session });
      expect(actual.initialization).toEqual({
        id: 2,
        session,
        ok: true,
        result: expectedInitialization,
      });
      expect(actual.start).toMatchObject({
        id: 3,
        session,
        ok: true,
        result: { state: 'running' },
      });
      expect(actual.stop).toMatchObject({ id: 4, session, ok: true, result: { state: 'paused' } });
      expect(actual.capture).toEqual({
        id: 5,
        session,
        ok: true,
        result: { state: 'disposed', exports: [] },
      });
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
      await chmod(staticDir, 0o755);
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

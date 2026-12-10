import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  pcx86ConstructionSchema,
  validatePcx86Abi3Initialization,
  type Pcx86Abi3Command,
} from '@emucat/contracts';
import { expect, it } from 'vitest';
import wire from '../../../deploy/test/fixtures/pcx86-abi3/fixtures.json' with { type: 'json' };
import expectedInitialization from '../../../deploy/test/fixtures/pcx86-abi3/effective.example.json' with { type: 'json' };
import examplePin from '../../../deploy/test/fixtures/pcx86-abi3/preview-pin.example.json' with { type: 'json' };
import definition from '../../../packages/contracts/fixtures/pcx86-construction/ibm-pc-5150.json' with { type: 'json' };
import { bundleAbi3Transport, launchChromium, startRuntimeOrigin } from './runtime-origin.js';

interface PreviewTransport {
  request<T>(
    command: Pcx86Abi3Command,
    payload: unknown,
    validate: (result: unknown) => T,
  ): Promise<T>;
  cancel(): void;
}

declare const previewTransport: {
  Abi3Transport: new (
    container: typeof document.body,
    identity: {
      url: string;
      origin: string;
      protocol: 3;
      adapter: 3;
      release: string;
      profileSha256: string;
    },
    onFault: (error: Error) => void,
  ) => PreviewTransport;
};
declare const document: {
  body: { querySelector(tag: 'iframe'): { src: string } | null };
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
const productionArchive = process.env.EMUCAT_ABI3_PRODUCTION_ARCHIVE;
const archive = productionArchive ?? previewArchive;
it.skipIf(!archive)(
  'constructs and fails closed on an actual verified ABI 3 Nginx origin',
  async () => {
    const staticDir = await mkdtemp(join(tmpdir(), 'emucat-abi3-static-'));
    const transportDir = await mkdtemp(join(tmpdir(), 'emucat-abi3-transport-'));
    let transportModule: Buffer;
    const app = createServer((request, response) => {
      if (request.url === '/transport.js') {
        response.setHeader('Content-Type', 'text/javascript; charset=UTF-8');
        response.end(transportModule);
        return;
      }
      response.setHeader('Content-Type', 'text/html; charset=UTF-8');
      response.end(
        '<!doctype html><title>ABI 3 preview integration fixture</title><script defer src="/transport.js"></script>',
      );
    });
    let runtime: Awaited<ReturnType<typeof startRuntimeOrigin>> | undefined;
    let browser: Awaited<ReturnType<typeof launchChromium>> | undefined;
    try {
      transportModule = await bundleAbi3Transport(transportDir);
      const verifierPath = new URL('../../../deploy/bin/browser-runtime.mjs', import.meta.url);
      const {
        verifyPreviewBundle,
        verifyBundle,
        validatePin,
      }: {
        verifyPreviewBundle: (archive: Buffer, pin: object) => Map<string, Buffer>;
        verifyBundle: (archive: Buffer, pin: unknown) => Map<string, Buffer>;
        validatePin: (
          data: unknown,
        ) => Pick<typeof examplePin, 'release' | 'archiveSha256' | 'profile'>;
      } = await import(verifierPath.href);
      const { archive: asset, manifest, runtimeOrigin, ...previewPin } = examplePin;
      expect(manifest).toBe('./manifest.example.json');
      expect(runtimeOrigin).toBe('https://runtime.example.invalid');
      const pinPath = process.env.EMUCAT_ABI3_PRODUCTION_PIN;
      if (productionArchive && !pinPath) throw new Error('Supply the trusted production pin');
      const pin: unknown = productionArchive
        ? JSON.parse(await readFile(pinPath!, 'utf8'))
        : { ...previewPin, asset, engine: 'pcx86' };
      const bytes = await readFile(archive!);
      const entries = productionArchive
        ? verifyBundle(bytes, pin)
        : verifyPreviewBundle(bytes, pin as object);
      const identity = productionArchive ? validatePin(pin) : previewPin;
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
        async ({ runtime, fixture, definition }) => {
          const { Abi3Transport } = previewTransport;
          const faults: string[] = [];
          const transport = new Abi3Transport(document.body, runtime, (error) =>
            faults.push(error.message),
          );
          const call = (command: Pcx86Abi3Command, payload: unknown = null) =>
            transport.request(command, payload, (result) => result);
          const currentSession = () => {
            const frame = document.body.querySelector('iframe');
            if (!frame) throw new Error('Expected an isolated preview frame');
            return new URLSearchParams(new URL(frame.src).hash.slice(1)).get('session');
          };
          try {
            const session = currentSession();
            const status = await call('status');
            const refused = (error: unknown) =>
              error instanceof Error
                ? { message: error.message, code: Reflect.get(error, 'refusal')?.code }
                : { message: 'unexpected non-error' };
            const earlyStart = await call('start').then(() => null, refused);
            const firmware = fixture.initializeExample.firmware.map(
              ({ bufferFixture, ...asset }) => {
                const bytes = new Uint8Array(asset.decoded.bytes);
                if (bufferFixture === 'reset-loop') bytes.set([0xeb, 0xfe], bytes.length - 16);
                else if (bufferFixture !== 'zero')
                  throw new Error('Unsupported synthetic firmware fixture');
                return { ...asset, buffer: bytes.buffer };
              },
            );
            const initialization = await call('initialize', {
              definition,
              firmware,
              media: fixture.initializeExample.media,
            });
            const transferred = firmware.every(({ buffer }) => buffer.byteLength === 0);
            const start = await call('start');
            const earlyCapture = await call('capture').then(() => null, refused);
            const screenshot = await transport.request(
              'screenshot',
              { display: null },
              async (result) => {
                if (
                  !result ||
                  typeof result !== 'object' ||
                  !('png' in result) ||
                  !(result.png instanceof Blob)
                )
                  throw new Error('Expected a structured-cloned PNG');
                return Array.from(new Uint8Array(await result.png.slice(0, 8).arrayBuffer()));
              },
            );
            const stop = await call('stop');
            const capture = await call('capture');
            const retired = document.body.querySelector('iframe') === null;
            const restarted = new Abi3Transport(document.body, runtime, (error) =>
              faults.push(error.message),
            );
            try {
              const nextSession = currentSession();
              await restarted.request('status', null, (result) => result);
              const restartedFrame = document.body.querySelector('iframe');
              if (!restartedFrame) throw new Error('Missing fresh runtime frame');
              restartedFrame.src = 'about:blank';
              const navigationDeadline = Date.now() + 5_000;
              while (document.body.querySelector('iframe') && Date.now() < navigationDeadline)
                await new Promise<void>((resolve) => setTimeout(resolve, 25));
              const navigation = await restarted
                .request('status', null, (result) => result)
                .then(() => null, refused);
              const navigationRetired = document.body.querySelector('iframe') === null;
              const isolated = new Abi3Transport(
                document.body,
                { ...runtime, profileSha256: 'f'.repeat(64) },
                (error) => faults.push(error.message),
              );
              const wrongProfile = await isolated
                .request('status', null, (result) => result)
                .then(() => null, refused);
              const profileRetired = document.body.querySelector('iframe') === null;
              isolated.cancel();
              const clean = new Abi3Transport(document.body, runtime, (error) =>
                faults.push(error.message),
              );
              const disposed = await clean.request('dispose', null, (result) => result);
              return {
                session,
                nextSession,
                status,
                earlyStart,
                initialization,
                start,
                earlyCapture,
                screenshot,
                stop,
                capture,
                transferred,
                retired,
                navigation,
                navigationRetired,
                wrongProfile,
                profileRetired,
                disposed,
                faults,
              };
            } finally {
              restarted.cancel();
            }
          } finally {
            transport.cancel();
          }
        },
        {
          runtime: {
            url: runtime.url,
            origin: runtime.origin,
            protocol: 3 as const,
            adapter: 3 as const,
            release: identity.release,
            profileSha256: identity.profile.sha256,
          },
          fixture: wire,
          definition,
        },
      );
      const authorized = pcx86ConstructionSchema.parse(definition);
      const fdc = authorized.components.find((part) => part.type === 'fdc');
      if (!fdc) throw new Error('Expected synthetic floppy controller');
      validatePcx86Abi3Initialization(actual.initialization, {
        definition: authorized,
        media: {
          floppy: {
            controller: fdc.id,
            slots: fdc.slots.map(({ id, capacityKiB }) => ({
              id,
              capacityKiB,
              supportedGeometries: [[40, 2, 9, 512]],
              selected: null,
            })),
          },
          hardDisk: null,
        },
      });
      expect(actual.status).toEqual(wire.transportStatusReply.result);
      expect(actual.earlyStart).toMatchObject({ code: 'invalid-state' });
      expect(actual.initialization).toEqual(expectedInitialization);
      expect(actual.start).toMatchObject({ state: 'running' });
      expect(actual.earlyCapture).toMatchObject({ code: 'invalid-state' });
      expect(actual.screenshot).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
      expect(actual.stop).toMatchObject({ state: 'paused' });
      expect(actual.capture).toEqual({ state: 'disposed', exports: [] });
      expect(actual.transferred).toBe(true);
      expect(actual.retired).toBe(true);
      expect(actual.nextSession).toMatch(/^[0-9a-f]{32}$/);
      expect(actual.nextSession).not.toBe(actual.session);
      expect(actual.navigation?.message).toMatch(/closed/);
      expect(actual.navigationRetired).toBe(true);
      expect(actual.wrongProfile?.message).toMatch(/did not connect|closed unexpectedly|profile/i);
      expect(actual.profileRetired).toBe(true);
      expect(actual.disposed).toEqual({ state: 'disposed' });
      expect(actual.faults).toHaveLength(2);
    } finally {
      try {
        await browser?.close();
      } finally {
        try {
          await runtime?.close();
        } finally {
          app.close();
          await Promise.all([
            rm(staticDir, { recursive: true, force: true }),
            rm(transportDir, { recursive: true, force: true }),
          ]);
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

import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  validatePcx86Abi3Initialization,
  type ConstructionBrowserLaunch,
  type Pcx86Abi3Command,
} from '@emucat/contracts';
import { expect, it } from 'vitest';
import {
  MAX_CONSTRUCTION_PACKAGE,
  reviewConstructionAssociation,
  verifyConstructionPackage,
} from '../src/browser-construction/import-package.js';
import {
  MAX_PACKAGE_BYTES,
  verifyHardwarePackage,
} from '../src/browser-library/hardware/package.js';
import { verifyConstructionRuntime } from '../src/browser-workbench/construction-runtime.js';
import { decodeRom, readBoundedFile } from '../src/browser-workbench/reference-package.js';
import { decodeTextScreen } from './reference-dos.js';
import { displayGlyphs, inspectFirmwareScreen } from './firmware-observation.js';
import { diagnosticFloppy, hasDiagnosticPattern } from './diagnostic-floppy.js';
import {
  bundleAbi3Transport,
  launchChromium,
  readLocalRuntimeTls,
  startRuntimeOrigin,
} from './runtime-origin.js';

interface Transport {
  request(
    command: Pcx86Abi3Command,
    payload: unknown,
    validate: (value: unknown) => unknown,
  ): Promise<unknown>;
  cancel(): void;
}

declare const previewTransport: {
  Abi3Transport: new (
    container: typeof document.body,
    identity: ConstructionBrowserLaunch['runtime'] & { profileSha256: string },
    onFault: () => void,
  ) => Transport;
};
declare const document: { body: { querySelector(tag: 'iframe'): unknown } };

const sha256 = (value: Uint8Array) => createHash('sha256').update(value).digest('hex');
const productionArchive = process.env.EMUCAT_ABI3_PRODUCTION_ARCHIVE;
const campaignPackage = process.env.EMUCAT_B5_QUALIFICATION_PACKAGE;
const diagnostic = process.env.EMUCAT_B5_DIAGNOSTIC === '1';
type Attempt = {
  level: 'L2' | 'L3' | 'bootstrap';
  result: 'passed' | 'partial' | 'inconclusive' | 'failed';
  reason: string;
  stage: string;
  screenshotSha256: string | null;
  observedMilestone: string | null;
  display?: string;
  setupResumed?: boolean;
  diagnosticResumed?: boolean;
  diagnostics?: { family: string; display: string; progress: number; decoded: boolean };
};

it.skipIf(!campaignPackage)(
  'observes real firmware on the exact production artifact without changing qualification records',
  async () => {
    const pinPath = process.env.EMUCAT_ABI3_PRODUCTION_PIN;
    const originalPath = process.env.EMUCAT_HARDWARE_TEST_PACKAGE;
    const output = process.env.EMUCAT_B5_QUALIFICATION_OUTPUT;
    if (!productionArchive || !pinPath || !originalPath || !output || !campaignPackage)
      throw new Error('Supply the private B5 qualification inputs and evidence path');
    const data = await verifyConstructionPackage(
      JSON.parse(
        (await readBoundedFile(campaignPackage, MAX_CONSTRUCTION_PACKAGE)).toString('utf8'),
      ),
    );
    const baseline = verifyHardwarePackage(await readBoundedFile(originalPath, MAX_PACKAGE_BYTES));
    const selected = new Set(process.env.EMUCAT_B5_ONLY?.split(',').filter(Boolean) ?? []);
    const floppyPath = process.env.EMUCAT_B5_DOS_FLOPPY;
    if (diagnostic && floppyPath) throw new Error('Choose one guest fixture per campaign');
    const guest = floppyPath ? await readBoundedFile(floppyPath, 368_640) : null;
    const floppyDigest = guest && sha256(guest);
    if (
      guest &&
      (!selected.size ||
        guest.length !== 368_640 ||
        floppyDigest !== '402efc0f1a4895215cdfdbf851ec678a539a6a929a9c729c43b433970536b432')
    )
      throw new Error(
        'Guest evidence requires exact selected definitions and the pinned PC-DOS floppy',
      );
    const definitions = new Map(
      data.definitions.map((definition) => [definition.digest, definition]),
    );
    const reviews = (data.crosswalk ?? []).filter(
      ({ definitionDigest, attach }) =>
        attach && (!selected.size || selected.has(definitionDigest)),
    );
    expect(reviews.length).toBeGreaterThan(0);
    if (selected.size) expect(reviews.length).toBe(selected.size);
    const tls = await readLocalRuntimeTls();
    const work = await mkdtemp(join(tmpdir(), 'emucat-b5-qualification-'));
    let sourceJs: Buffer;
    const app = createServer({ cert: tls.cert, key: tls.key }, (request, response) => {
      if (request.url === '/transport.js') {
        response.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        response.end(sourceJs);
      } else if (request.url === '/') {
        response.setHeader('Content-Type', 'text/html; charset=utf-8');
        response.end(
          '<!doctype html><title>Local ABI 3 qualification</title><script defer src="/transport.js"></script>',
        );
      } else response.writeHead(404).end();
    });
    let runtime: Awaited<ReturnType<typeof startRuntimeOrigin>> | undefined;
    let browser: Awaited<ReturnType<typeof launchChromium>> | undefined;
    try {
      const appReady = new Promise<void>((resolve, reject) => {
        app.once('error', reject);
        app.listen(0, 'localhost', resolve);
      });
      sourceJs = await bundleAbi3Transport(work);
      await appReady;
      const address = app.address();
      if (!address || typeof address === 'string') throw new Error('Missing local HTTPS listener');
      const origin = `https://localhost:${address.port}`;
      const bundle = await readBoundedFile(productionArchive, 8 * 1024 * 1024);
      const pin: unknown = JSON.parse((await readBoundedFile(pinPath, 16_384)).toString('utf8'));
      const verifier = new URL('../../../deploy/bin/browser-runtime.mjs', import.meta.url);
      const {
        validatePin,
        verifyBundle,
      }: {
        validatePin(value: unknown): { archiveSha256: string };
        verifyBundle(bytes: Buffer, pin: unknown): Map<string, Buffer>;
      } = await import(verifier.href);
      const { archiveSha256 } = validatePin(pin);
      const staticDir = join(work, 'static');
      await mkdir(staticDir, { mode: 0o755 });
      for (const [name, bytes] of verifyBundle(bundle, pin))
        await writeFile(join(staticDir, name), bytes, { mode: 0o644 });
      runtime = await startRuntimeOrigin(staticDir, origin, archiveSha256, 3, tls);
      const { identity, profile } = await verifyConstructionRuntime(
        bundle,
        pin,
        runtime.url,
        origin,
        'production',
      );
      browser = await launchChromium(tls);
      const attempts = [];
      const environment = {
        platform: process.platform,
        arch: process.arch,
        node: process.version,
        browser: browser.version(),
      };
      for (const review of reviews) {
        const definition = definitions.get(review.definitionDigest);
        if (!definition || !(await reviewConstructionAssociation(definition, review)).attachable)
          throw new Error('A proposed configuration lacks an exact crosswalk');
        const firmware = definition.firmware.map((use) => {
          const asset = review.assets.find(({ binding }) => binding === use.id);
          const original = asset?.originalSha256 && baseline.originals.get(asset.originalSha256);
          if (!asset?.originalSha256 || !original)
            throw new Error('Campaign firmware is not present in the verified B3 package');
          const decoded =
            use.format === 'bin' || use.format === 'rom'
              ? original
              : decodeRom(original, asset.decoded.bytes);
          if (decoded.length !== asset.decoded.bytes || sha256(decoded) !== asset.decoded.sha256)
            throw new Error('Campaign firmware does not match its decoded identity');
          return {
            use: use.id,
            assetId: asset.assetId,
            consumer: use.consumer,
            format: use.format,
            role: use.role,
            sourcePath: use.sourcePath,
            sourceRevision: asset.revision,
            originalSha256: asset.originalSha256,
            decoded: asset.decoded,
            data: decoded.toString('base64'),
          };
        });
        const fdc = definition.components.find((part) => part.type === 'fdc');
        const hdc = definition.components.find((part) => part.type === 'hdc');
        const board = definition.components.find((part) => part.type === 'chipset');
        const displays = definition.components.filter((part) => part.type === 'video');
        if (!fdc || !displays.length) throw new Error('Missing bound display or floppy topology');
        const display = displays[0]!;
        const dosGlyphs =
          guest && display.model === 'cga' && displays.length === 1
            ? displayGlyphs(display, firmware)
            : null;
        const probe = diagnostic ? diagnosticFloppy(definition.digest) : null;
        const bootImage = probe?.image ?? guest;
        const mediaDigest = bootImage && sha256(bootImage);
        const floppy: ConstructionBrowserLaunch['media']['floppy']['slots'][number]['selected'] =
          mediaDigest
            ? {
                id: probe ? 'b5-boot-probe' : 'b5-pc-dos-330',
                chs: [40, 2, 9, 512],
                sha256: mediaDigest,
                readOnly: true,
              }
            : null;
        if (guest && (!dosGlyphs || fdc.slots[0]?.id !== 'A' || fdc.slots[0].capacityKiB < 360))
          throw new Error(
            'Selected definition does not support the CGA DOS observer and 360 KiB fixture',
          );
        const media: ConstructionBrowserLaunch['media'] = {
          floppy: {
            controller: fdc.id,
            slots: fdc.slots.map(({ id, capacityKiB }, index) => ({
              id,
              capacityKiB,
              selected: index === 0 ? floppy : null,
              supportedGeometries: [],
            })),
          },
          hardDisk: hdc
            ? {
                controller: hdc.id,
                model: hdc.model,
                interface: hdc.interface,
                table: hdc.table,
                slots: hdc.slots.flatMap(({ index, constraint }) =>
                  index === 0 || index === 1
                    ? [{ index, constraint, selected: null, selectable: false }]
                    : [],
                ),
              }
            : null,
        };
        for (const slot of media.floppy.slots) {
          for (const size of profile.parameters.floppy.mediaKiB) {
            const shape = profile.parameters.floppy.shapes[size];
            if (size <= slot.capacityKiB && shape) slot.supportedGeometries.push(shape);
          }
        }
        const attempt: Attempt = {
          level: probe ? 'bootstrap' : guest ? 'L3' : 'L2',
          result: 'failed',
          reason: 'setup',
          stage: 'setup',
          screenshotSha256: null,
          observedMilestone: null,
        };
        const startedAt = new Date().toISOString();
        const page = await browser.newPage();
        const call = (command: Pcx86Abi3Command, payload: unknown = null) =>
          page.evaluate(
            ({ command, payload }) => {
              const port = Reflect.get(globalThis, 'qualificationPort') as Transport;
              return port.request(command, payload, async (value) => {
                if (command !== 'screenshot') return value;
                if (
                  !value ||
                  typeof value !== 'object' ||
                  !('png' in value) ||
                  !(value.png instanceof Blob)
                )
                  throw new Error('Missing native PNG screenshot');
                return Array.from(new Uint8Array(await value.png.arrayBuffer()));
              });
            },
            { command, payload },
          );
        async function press(scan: number) {
          await call('scan', [scan]);
          await new Promise<void>((resolve) => setTimeout(resolve, 75));
          await call('scan', [scan | 0x80]);
        }
        async function screenshot(display: string): Promise<Buffer> {
          const result = await call('screenshot', { display });
          if (!Array.isArray(result) || !result.length)
            throw new Error('Missing native display evidence');
          return Buffer.from(result);
        }
        async function findText(
          glyphs: Buffer,
          layout: NonNullable<Parameters<typeof decodeTextScreen>[3]>,
          matches: (text: string) => boolean,
          duration: number,
        ) {
          const deadline = Date.now() + duration;
          do {
            const png = await screenshot(display.id);
            const text = await decodeTextScreen(png, glyphs, 80, layout);
            if (matches(text)) return { png, text };
            await new Promise<void>((resolve) => setTimeout(resolve, 250));
          } while (Date.now() < deadline);
          return null;
        }
        let connected = false;
        try {
          await page.goto(origin, { timeout: 10_000 });
          await page.evaluate((identity) => {
            const port = new previewTransport.Abi3Transport(
              document.body,
              {
                ...identity,
                profileSha256: identity.profile.sha256,
              },
              () => undefined,
            );
            Reflect.set(globalThis, 'qualificationPort', port);
          }, identity);
          connected = true;
          attempt.stage = 'initialize';
          const initialization = await page.evaluate(
            ({ definition, firmware, slots, disks, floppy, floppyData, controller }) => {
              const port = Reflect.get(globalThis, 'qualificationPort') as Transport;
              const floppies: unknown[] = Array(slots).fill(null);
              if (floppy && floppyData)
                floppies[0] = {
                  id: floppy.id,
                  chs: floppy.chs,
                  readOnly: true,
                  controller,
                  slot: 'A',
                  capacityKiB: 360,
                  bytes: Uint8Array.from(atob(floppyData), (char) => char.charCodeAt(0)).buffer,
                };
              return port.request(
                'initialize',
                {
                  definition,
                  firmware: firmware.map(({ data, ...use }) => ({
                    ...use,
                    buffer: Uint8Array.from(atob(data), (char) => char.charCodeAt(0)).buffer,
                  })),
                  media: { floppies, hardDisks: Array(disks).fill(null) },
                },
                (value) => value,
              );
            },
            {
              definition,
              firmware,
              slots: fdc.slots.length,
              disks: hdc?.slots.length ?? 0,
              floppy,
              floppyData: bootImage?.toString('base64'),
              controller: fdc.id,
            },
          );
          validatePcx86Abi3Initialization(initialization, { definition, media });
          attempt.stage = 'start';
          expect(await call('start')).toMatchObject({ state: 'running' });
          attempt.stage = 'display';
          await call('display', { display: display.id });
          let png: Buffer;
          if (probe) {
            attempt.stage = 'diagnostic-bootstrap';
            png = await screenshot(display.id);
            attempt.result = 'inconclusive';
            attempt.reason = 'diagnostic-bootstrap-not-observed';
            let deadline = Date.now() + 22_000;
            let active = display;
            let matched = false;
            do {
              for (const video of displays) {
                if (video !== active) {
                  await call('display', { display: video.id });
                  active = video;
                }
                const image = await screenshot(video.id);
                if (await hasDiagnosticPattern(image, probe.pattern, false)) {
                  matched = true;
                  png = image;
                  break;
                }
                if (attempt.reason === 'diagnostic-bootstrap-not-observed') png = image;
                if (!attempt.setupResumed && !attempt.diagnosticResumed) {
                  const glyphs = displayGlyphs(video, firmware);
                  if (glyphs) {
                    const { prompt } = await inspectFirmwareScreen(
                      image,
                      glyphs,
                      board?.model ?? '',
                      false,
                    );
                    if (prompt?.kind === 'setup') {
                      await press(0x3b);
                      attempt.setupResumed = true;
                    } else if (prompt?.kind === 'diagnostic') {
                      png = image;
                      attempt.reason = 'firmware-diagnostic-requires-review';
                      if (
                        prompt.scan === 0x3b &&
                        process.env.EMUCAT_B5_RESUME_XT_DIAGNOSTIC === '1'
                      ) {
                        await press(prompt.scan);
                        attempt.diagnosticResumed = true;
                        deadline += 5_000;
                      }
                    }
                  }
                }
              }
              if (!matched) await new Promise<void>((resolve) => setTimeout(resolve, 400));
            } while (!matched && Date.now() < deadline);
            if (matched) {
              attempt.display = active.id;
              attempt.observedMilestone = 'boot-sector-executed';
              attempt.reason = 'diagnostic-keyboard-response-not-observed';
              await press(0x1c);
              await call('releaseAll');
              const inputDeadline = Date.now() + 5_000;
              do {
                const image = await screenshot(active.id);
                if (await hasDiagnosticPattern(image, probe.pattern, true)) {
                  png = image;
                  attempt.result = 'passed';
                  attempt.reason = 'boot-sector-and-enter-challenge';
                  attempt.observedMilestone = 'boot-sector-and-bios-keyboard';
                  break;
                }
                await new Promise<void>((resolve) => setTimeout(resolve, 250));
              } while (Date.now() < inputDeadline);
            }
          } else if (guest && dosGlyphs) {
            const expectText = async (pattern: RegExp) => {
              const observed = await findText(
                dosGlyphs.font,
                dosGlyphs.layouts[0]!,
                (text) => pattern.test(text),
                30_000,
              );
              if (!observed) throw new Error('Guest did not reach its expected text milestone');
              return observed;
            };
            attempt.stage = 'guest-date-prompt';
            await expectText(/Enter new date/i);
            await press(0x1c);
            attempt.stage = 'guest-time-prompt';
            await expectText(/Enter new time/i);
            await press(0x1c);
            attempt.stage = 'guest-version';
            await expectText(/^A>\s*$/im);
            for (const scan of [0x2f, 0x12, 0x13]) await press(scan);
            await expectText(/^A>ver\s*$/im);
            await press(0x1c);
            png = (await expectText(/DOS Version\s+3[.,]30/i)).png;
            await call('releaseAll');
            await call('exchange', { controller: fdc.id, slot: 'A', medium: null });
            attempt.observedMilestone = 'pc-dos-3.30-floppy-boot-and-keyboard';
            attempt.result = 'partial';
            attempt.reason = 'floppy-boot-keyboard-version-and-eject-only';
          } else {
            attempt.stage = 'post-milestone';
            const family = board?.model ?? 'unknown';
            const basic = definition.firmware.some(({ role }) => role === 'basic');
            png = await screenshot(display.id);
            let best = png;
            attempt.result = 'inconclusive';
            attempt.reason = 'no-decodable-firmware-text';
            for (const video of displays) {
              const glyphs = displayGlyphs(video, firmware);
              if (!glyphs) continue;
              if (video !== display) await call('display', { display: video.id });
              const begin = Date.now();
              const deadline = begin + (basic ? 18_000 : 12_000);
              let idle = begin + (basic ? 15_000 : 5_000);
              let progress = 0;
              let previous = '';
              do {
                const image = await screenshot(video.id);
                const { text, prompt } = await inspectFirmwareScreen(image, glyphs, family, basic);
                if (text && text !== previous) {
                  progress++;
                  previous = text;
                  best = image;
                  idle = Math.max(idle, Date.now() + 3_000);
                  attempt.reason = 'decoded-text-without-calibrated-firmware-milestone';
                }
                attempt.diagnostics = {
                  family,
                  display: video.model,
                  progress,
                  decoded: Boolean(previous),
                };
                if (prompt) {
                  attempt.observedMilestone = prompt.kind;
                  attempt.reason = `${prompt.kind}-without-confirmed-keyboard-response`;
                  best = image;
                  if (prompt.kind !== 'diagnostic' && prompt.scan !== undefined) {
                    attempt.stage = 'keyboard';
                    await press(prompt.scan);
                    await call('releaseAll');
                    const until = Date.now() + 4_000;
                    do {
                      const next = await screenshot(video.id);
                      const after = await inspectFirmwareScreen(next, glyphs, family, basic);
                      const responded =
                        prompt.kind === 'rom-basic'
                          ? !/^a\s*$/im.test(text) && /^a\s*$/im.test(after.text)
                          : (prompt.kind === 'setup' &&
                              after.prompt?.kind === 'missing-boot-medium') ||
                            (prompt.kind === 'missing-boot-medium' &&
                              after.prompt?.kind === 'rom-basic');
                      if (responded) {
                        attempt.result = 'passed';
                        attempt.reason = `${prompt.kind}-and-observable-keyboard-response`;
                        best = next;
                        break;
                      }
                    } while (Date.now() < until);
                  }
                  break;
                }
                await new Promise<void>((resolve) => setTimeout(resolve, 400));
              } while (Date.now() < idle && Date.now() < deadline);
              if (attempt.observedMilestone) break;
            }
            png = best;
          }
          attempt.stage = 'write-evidence';
          await writeFile(join(output, `${definition.digest}.png`), png, {
            flag: 'wx',
            mode: 0o600,
          });
          attempt.screenshotSha256 = sha256(png);
          attempt.stage = 'observed';
        } catch {
          attempt.result = 'failed';
          attempt.reason = `runtime-${attempt.stage}-failed`;
          if (guest && attempt.stage.startsWith('guest-')) {
            try {
              const image = await screenshot(display.id);
              await writeFile(join(output, `${definition.digest}.png`), image, {
                flag: 'wx',
                mode: 0o600,
              });
              attempt.screenshotSha256 = sha256(image);
            } catch {
              attempt.reason += '-without-screen-evidence';
            }
          }
        } finally {
          try {
            if (connected) {
              expect(await call('dispose')).toEqual({ state: 'disposed' });
              expect(
                await page.evaluate(() => document.body.querySelector('iframe') === null),
              ).toBe(true);
            }
          } catch {
            if (attempt.result !== 'failed') attempt.reason = 'runtime-disposal-failed';
            attempt.result = 'failed';
          } finally {
            await page.close();
          }
        }
        attempts.push({
          ...attempt,
          startedAt,
          finishedAt: new Date().toISOString(),
          membership: review.attach,
          definitionDigest: definition.digest,
          sourceRoot: definition.source.root,
          firmware: firmware.map(
            ({
              use,
              assetId,
              consumer,
              format,
              role,
              sourcePath,
              sourceRevision,
              originalSha256,
              decoded,
            }) => ({
              use,
              assetId,
              consumer,
              format,
              role,
              sourcePath,
              sourceRevision,
              originalSha256,
              decoded,
            }),
          ),
          media: floppy ? [floppy] : [],
          screenshot: attempt.screenshotSha256 ? `${definition.digest}.png` : null,
        });
        await writeFile(
          join(output, `${definition.digest}.json`),
          JSON.stringify({
            version: 1,
            procedure: diagnostic
              ? 'pcx86-abi3-diagnostic-bootstrap-v1'
              : guest
                ? 'pcx86-abi3-pc-dos-floppy-v1'
                : 'pcx86-abi3-real-firmware-v1',
            environment,
            runtime: {
              archiveSha256,
              profileSha256: profile.sha256,
              sourceRevision: identity.sourceRevision,
            },
            packageSha256: data.packageSha256,
            attempt: attempts.at(-1),
          }),
          { flag: 'wx', mode: 0o600 },
        );
      }
      expect(attempts).toHaveLength(reviews.length);
    } finally {
      try {
        await browser?.close();
      } finally {
        try {
          await runtime?.close();
        } finally {
          app.close();
          await rm(work, { recursive: true, force: true });
        }
      }
    }
  },
  diagnostic ? 50 * 60_000 : 15 * 60_000,
);

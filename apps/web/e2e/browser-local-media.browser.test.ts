import { extname, join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import {
  browserFloppyShapes,
  nvramDigestInput,
  PCX86_NVRAM_CODEC,
  PCX86_RAW_NVRAM_CODEC,
  rawNvramDigestInput,
  type BrowserNvram,
  type BrowserNvramTarget,
  type BrowserRawNvram,
  type BrowserRawNvramTarget,
  type PersistentMedia,
  type WorkbenchNvramSave,
} from '@emucat/contracts';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { LocalMediaRepository, PersonalFloppy } from '../src/workbench/local-media';
import { startServer, type HarnessServer } from './server';
import { runVite } from './vite-build';

declare global {
  interface Window {
    LocalMediaRepository: typeof LocalMediaRepository;
  }
}

const deploy = '980b250d-ade6-4f2c-9a3e-569607523ce2';
const account = '20d02c31-7f38-41c5-98cd-dac02111d241';
const otherAccount = '16eb6b71-51cd-4a05-95e3-f3cac46f0c93';
const media: PersonalFloppy = {
  kind: 'personal-floppy',
  id: '98cbfdc8-b6ab-4b13-acdc-ff20612d010b',
  label: 'Guest floppy',
  chs: [40, 2, 9, 512],
  provenance: { kind: 'blank' },
};
const fixture = { deploy, account, otherAccount, media };
const previousWorkbench = process.env.EMUCAT_B5G5B1_R1B_ROLLBACK_WEB_HARNESS;
let host: HarnessServer;
let browser: Browser;

beforeAll(async () => {
  runVite(['build', '--config', 'e2e/vite.config.ts', '--logLevel', 'warn']);
  const root = fileURLToPath(new URL('.', import.meta.url));
  host = await startServer(join(root, 'dist'));
  const executablePath = process.env.EMUCAT_BROWSER_PATH;
  browser = executablePath
    ? await chromium.launch({ executablePath })
    : await chromium
        .launch({ channel: 'chrome' })
        .catch(() => chromium.launch({ channel: 'msedge' }));
}, 120_000);

afterAll(async () => {
  await browser?.close();
  await host?.close();
});

async function open(page: Page) {
  await page.goto(host.url);
  await page.waitForFunction(() => !!window.LocalMediaRepository);
}

async function save(page: Page, marker: number, expected: string | null) {
  return page.evaluate(
    async ({ config, marker, expected }) => {
      const repo = new window.LocalMediaRepository(config.deploy, config.account);
      const bytes = new Uint8Array(368_640);
      bytes[1000] = marker;
      try {
        return { revision: await repo.save(config.media, bytes.buffer, expected) };
      } catch (error) {
        return { error: Reflect.get(error as object, 'code') as string };
      }
    },
    { config: fixture, marker, expected },
  );
}

it('retains all 720 KiB of a personal floppy across a new Workbench page', async () => {
  const floppy: PersonalFloppy = {
    ...media,
    id: randomUUID(),
    chs: browserFloppyShapes[720],
    provenance: { kind: 'import', filename: '720k.img' },
  };
  const context = await browser.newContext();
  try {
    const first = await context.newPage();
    await open(first);
    const length = 737_280;
    const revision = await first.evaluate(
      async ({ deploy, account, floppy, length }) => {
        const repo = new window.LocalMediaRepository(deploy, account);
        const bytes = new Uint8Array(length);
        bytes[length - 1] = 0xab;
        return repo.save(floppy, bytes.buffer, null);
      },
      { deploy, account, floppy, length },
    );
    await first.close();
    const second = await context.newPage();
    await open(second);
    const observed = await second.evaluate(
      async ({ deploy, account, floppy }) => {
        const repo = new window.LocalMediaRepository(deploy, account);
        const image = await repo.discover(floppy);
        if (image.state !== 'available') throw new Error('Expected the saved 720 KiB image.');
        return {
          length: image.bytes.byteLength,
          lastByte: new Uint8Array(image.bytes).at(-1),
          chs: image.media.chs,
          revision: image.revision,
        };
      },
      { deploy, account, floppy },
    );
    expect(observed).toEqual({ length, lastByte: 0xab, chs: floppy.chs, revision });
  } finally {
    await context.close();
  }
});

it.each(['legacy', 'raw'] as const)(
  'retains %s NVRAM without disks, recovers an interrupted save and keeps a reset revision across reload',
  async (format) => {
    const target: BrowserNvramTarget = {
      codec: PCX86_NVRAM_CODEC,
      vmId: randomUUID(),
      definitionDigest: 'b9dab88ea3768d788dbac6feaa95b29f1610291742b0fc7e8fdcab99cdb46b2f',
      biosSha256: '834ce0ae3865e1be69c81eaedf32e7d663b4927c29dcea38748659bf15da4d43',
      ...(format === 'raw' ? { definitionVersion: 2 } : {}),
    };
    const { codec, definitionDigest, biosSha256 } = target;
    const data: BrowserNvram = { codec, definitionDigest, biosSha256, value: 1, sha256: '' };
    data.sha256 = createHash('sha256').update(nvramDigestInput(target, data)).digest('hex');
    const rawIdentity = {
      codec: PCX86_RAW_NVRAM_CODEC,
      deviceModel: 'deskpro386',
      definitionVersion: 2,
      definitionDigest,
      biosSha256,
    } as const;
    const rawTarget: BrowserRawNvramTarget = { ...rawIdentity, vmId: target.vmId };
    const rawRecord: BrowserRawNvram = {
      ...rawIdentity,
      byteLength: 47,
      payloadHex: '00'.repeat(46) + 'a5',
      sha256: '0'.repeat(64),
    };
    rawRecord.sha256 = createHash('sha256')
      .update(rawNvramDigestInput(rawTarget, rawRecord))
      .digest('hex');
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await open(page);
      const firstLegacy = { target, record: data, expected: null, attempt: randomUUID() };
      const input: WorkbenchNvramSave =
        format === 'raw'
          ? { target: rawTarget, record: rawRecord, expected: null, attempt: firstLegacy.attempt }
          : firstLegacy;
      const first = await page.evaluate(
        async ({ fixture, input, firstLegacy, raw }) => {
          const repo = new window.LocalMediaRepository(fixture.deploy, fixture.account);
          const key = `emucat-browser-media-v1:${fixture.deploy}-${fixture.account}`;
          const legacy = raw ? await repo.saveNvram(firstLegacy) : null;
          const ledgerBefore = localStorage.getItem(key);
          const saved = await repo.saveNvram(input);
          let manifestBytes: number | undefined;
          if (raw) {
            const root = await navigator.storage.getDirectory();
            const store = await root.getDirectoryHandle('emucat-browser-raw-nvram-v1');
            const account = await store.getDirectoryHandle(`${fixture.deploy}-${fixture.account}`);
            const rawDir = await account.getDirectoryHandle(
              `nvraw-${input.target.vmId}-${input.target.definitionDigest}`,
            );
            manifestBytes = (await (await rawDir.getFileHandle('a.nvram.json')).getFile()).size;
          }
          return { saved, retry: await repo.saveNvram(input), legacy, ledgerBefore, manifestBytes };
        },
        { fixture, input, firstLegacy, raw: format === 'raw' },
      );
      expect(first.retry).toEqual(first.saved);
      if (format === 'raw') expect(first.manifestBytes).toBe(899);
      let legacyAfterRollback = first.legacy;
      let ledgerAfterRollback = first.ledgerBefore;
      if (format === 'raw' && previousWorkbench) {
        await page.route(`${host.url}/r1b-previous/**`, async (route) => {
          const path = new URL(route.request().url()).pathname.slice('/r1b-previous/'.length);
          if (path && !/^assets\/[A-Za-z0-9._-]+$/.test(path)) {
            await route.abort();
            return;
          }
          const file = join(previousWorkbench, path || 'index.html');
          const extension = extname(file);
          await route.fulfill({
            body: await readFile(file),
            contentType:
              extension === '.js'
                ? 'application/javascript'
                : extension === '.css'
                  ? 'text/css'
                  : 'text/html',
          });
        });
        await page.goto(`${host.url}/r1b-previous/`);
        await page.waitForFunction(() => !!window.LocalMediaRepository);
        const old = await page.evaluate(
          async ({ fixture, target }) => {
            const repo = new window.LocalMediaRepository(fixture.deploy, fixture.account);
            const previous = await repo.discoverNvram(target);
            if (!previous?.record)
              throw new Error('The previous Workbench could not read legacy NVRAM.');
            const saved = await repo.saveNvram({
              target,
              record: null,
              expected: previous.revision,
              attempt: crypto.randomUUID(),
            });
            return {
              previous,
              saved,
              ledger: localStorage.getItem(
                `emucat-browser-media-v1:${fixture.deploy}-${fixture.account}`,
              ),
            };
          },
          { fixture, target },
        );
        expect(old.previous.revision).toBe(first.legacy?.revision);
        expect(old.previous.record).toEqual(data);
        legacyAfterRollback = old.saved;
        ledgerAfterRollback = old.ledger;
      }
      await open(page);
      const after = await page.evaluate(
        async ({ fixture, input, saved }) => {
          const repo = new window.LocalMediaRepository(fixture.deploy, fixture.account);
          const other = new window.LocalMediaRepository(fixture.deploy, fixture.otherAccount);
          const original = FileSystemFileHandle.prototype.createWritable;
          FileSystemFileHandle.prototype.createWritable = function () {
            throw new DOMException('Injected quota failure', 'QuotaExceededError');
          };
          try {
            await repo
              .saveNvram({
                ...input,
                record: null,
                attempt: crypto.randomUUID(),
                expected: saved.revision,
              })
              .then(
                () => {
                  throw Error('Interrupted save unexpectedly succeeded');
                },
                (error: DOMException) => {
                  if (error.name !== 'QuotaExceededError') throw error;
                },
              );
          } finally {
            FileSystemFileHandle.prototype.createWritable = original;
          }
          const interrupted = await repo.discoverNvram(input.target).then(
            () => null,
            (error: { code: string; revision: string }) =>
              error.code === 'unknown' ? error.revision : null,
          );
          if (!interrupted)
            throw Error('Interrupted publication was indistinguishable from absence');
          await repo.recoverNvram(input.target, interrupted);
          const before = await repo.discoverNvram(input.target);
          const rawFormat = input.target.codec === 'pcx86-at-cmos-ram-v1';
          const previous = rawFormat
            ? await repo.saveNvram({
                ...input,
                expected: saved.revision,
                attempt: crypto.randomUUID(),
              })
            : saved;
          let updatedManifestBytes: number | undefined;
          if (rawFormat) {
            const root = await navigator.storage.getDirectory();
            const store = await root.getDirectoryHandle('emucat-browser-raw-nvram-v1');
            const account = await store.getDirectoryHandle(`${fixture.deploy}-${fixture.account}`);
            const rawDir = await account.getDirectoryHandle(
              `nvraw-${input.target.vmId}-${input.target.definitionDigest}`,
            );
            updatedManifestBytes = (await (await rawDir.getFileHandle('b.nvram.json')).getFile())
              .size;
          }
          const reset = await repo.saveNvram({
            ...input,
            record: null,
            attempt: crypto.randomUUID(),
            expected: previous.revision,
          });
          const stale = await repo
            .saveNvram({ ...input, expected: saved.revision, attempt: crypto.randomUUID() })
            .then(
              () => 'unexpected success',
              (error: { code: string }) => error.code,
            );
          return {
            before,
            reset,
            stale,
            updatedManifestBytes,
            other: await other.discoverNvram(input.target),
          };
        },
        { fixture, input, saved: first.saved },
      );
      expect(after.before?.record).toEqual(input.record);
      expect(after.other).toBeNull();
      expect(after.stale).toBe('conflict');
      await open(page);
      expect(
        await page.evaluate(
          ({ fixture, target }) =>
            new window.LocalMediaRepository(fixture.deploy, fixture.account).discoverNvram(target),
          { fixture, target: input.target },
        ),
      ).toEqual({ target: input.target, revision: after.reset.revision, record: null });
      if (format === 'raw') {
        expect(after.updatedManifestBytes).toBe(933);
        expect(
          await page.evaluate(
            async ({ fixture, target }) => {
              const repo = new window.LocalMediaRepository(fixture.deploy, fixture.account);
              return {
                legacy: await repo.discoverNvram(target),
                ledger: localStorage.getItem(
                  `emucat-browser-media-v1:${fixture.deploy}-${fixture.account}`,
                ),
                personal: await repo.list(),
              };
            },
            { fixture, target },
          ),
        ).toEqual({
          legacy: {
            target,
            revision: legacyAfterRollback?.revision,
            record: legacyAfterRollback?.record,
          },
          ledger: ledgerAfterRollback,
          personal: [],
        });
      }
    } finally {
      await context.close();
    }
  },
);

it('keeps OPFS revisions across reload, isolates accounts/profiles and arbitrates concurrent saves', async () => {
  const context = await browser.newContext();
  const independent = await browser.newContext();
  try {
    const [one, two, profile] = await Promise.all([
      context.newPage(),
      context.newPage(),
      independent.newPage(),
    ]);
    await Promise.all([open(one), open(two), open(profile)]);
    const first = await save(one, 11, null);
    expect(first.revision).toBeDefined();
    const results = await Promise.all([
      save(one, 22, first.revision!),
      save(two, 33, first.revision!),
    ]);
    expect(results.filter((item) => item.revision)).toHaveLength(1);
    expect(results.filter((item) => item.error)).toEqual([{ error: 'conflict' }]);
    await open(one);
    const afterReload = await one.evaluate(async ({ deploy, account, otherAccount, media }) => {
      const current = await new window.LocalMediaRepository(deploy, account).discover(media);
      const other = await new window.LocalMediaRepository(deploy, otherAccount).discover(media);
      return {
        marker: current.state === 'available' ? new Uint8Array(current.bytes)[1000] : null,
        revision: current.state === 'available' ? current.revision : null,
        other: other.state,
      };
    }, fixture);
    expect(afterReload).toEqual({
      marker: results[0].revision ? 22 : 33,
      revision: results.find((result) => result.revision)?.revision,
      other: 'absent',
    });
    await one.evaluate(async ({ deploy, account, media }) => {
      const controller = new AbortController();
      await new window.LocalMediaRepository(deploy, account).holdPersonal(
        media.id,
        controller.signal,
      );
      Object.assign(window, { releaseTestMedia: () => controller.abort() });
    }, fixture);
    const concurrentAcquisition = await two.evaluate(async ({ deploy, account, media }) => {
      const scope = new AbortController();
      return new window.LocalMediaRepository(deploy, account)
        .holdPersonal(media.id, scope.signal)
        .then(
          (release) => {
            release();
            return 'acquired';
          },
          (error: unknown) => Reflect.get(error as object, 'code'),
        );
    }, fixture);
    expect(concurrentAcquisition).toBe('conflict');
    await one.evaluate(() => (Reflect.get(window, 'releaseTestMedia') as () => void)());
    expect(
      await profile.evaluate(
        async ({ deploy, account, media }) =>
          (await new window.LocalMediaRepository(deploy, account).discover(media)).state,
        fixture,
      ),
    ).toBe('absent');
    const deleted = await one.evaluate(
      async ({ deploy, account, media, revision }) => {
        const repo = new window.LocalMediaRepository(deploy, account);
        await repo.delete(media, revision);
        return repo.discover(media);
      },
      { deploy, account, media, revision: afterReload.revision! },
    );
    expect(deleted).toMatchObject({ state: 'absent', revision: expect.any(String) });
    expect(await save(two, 22, first.revision!)).toEqual({ error: 'conflict' });
  } finally {
    await Promise.all([context.close(), independent.close()]);
  }
});

it('recovers a known interrupted write explicitly and reconciles a committed result after losing its acknowledgement', async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await open(page);
    const first = await save(page, 11, null);
    const result = await page.evaluate(
      async ({ deploy, account, media, revision }) => {
        const repo = new window.LocalMediaRepository(deploy, account);
        const bytes = new Uint8Array(368_640);
        bytes[1000] = 22;
        const original = FileSystemFileHandle.prototype.createWritable;
        FileSystemFileHandle.prototype.createWritable = function () {
          throw new DOMException('Injected quota failure', 'QuotaExceededError');
        };
        const refused = await repo
          .save(media, bytes.buffer, revision)
          .catch((error: unknown) => Reflect.get(error as object, 'code'));
        FileSystemFileHandle.prototype.createWritable = original;
        const interrupted = await repo.discover(media);
        await repo.recover(media, revision);
        const restored = await repo.discover(media);
        FileSystemFileHandle.prototype.createWritable = async function (...args) {
          const writer = await original.call(this, ...args);
          if (this.name.endsWith('.json')) {
            const close = writer.close.bind(writer);
            writer.close = async () => {
              await close();
              throw new Error('Injected lost acknowledgement');
            };
          }
          return writer;
        };
        const unconfirmed = await repo
          .save(media, bytes.buffer, revision)
          .catch((error: unknown) => Reflect.get(error as object, 'code'));
        FileSystemFileHandle.prototype.createWritable = original;
        return {
          refused,
          interrupted: interrupted.state,
          restored: restored.state === 'available' ? new Uint8Array(restored.bytes)[1000] : null,
          unconfirmed,
        };
      },
      { deploy, account, media, revision: first.revision! },
    );
    expect(result).toEqual({
      refused: 'quota',
      interrupted: 'unavailable',
      restored: 11,
      unconfirmed: 'unknown',
    });
    await open(page);
    const after = await page.evaluate(async ({ deploy, account, media }) => {
      const repo = new window.LocalMediaRepository(deploy, account);
      const current = await repo.discover(media);
      return current.state === 'available' ? new Uint8Array(current.bytes)[1000] : null;
    }, fixture);
    expect(after).toBe(22);
  } finally {
    await context.close();
  }
});

it('does not replace corrupt, deleted, lost or unsupported storage with an absent source', async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await open(page);
    expect((await save(page, 11, null)).revision).toBeDefined();
    const states = await page.evaluate(async ({ deploy, account, media }) => {
      const repo = new window.LocalMediaRepository(deploy, account);
      const root = await navigator.storage.getDirectory();
      const parent = await root.getDirectoryHandle('emucat-browser-media-v1');
      const scoped = await parent.getDirectoryHandle(`${deploy}-${account}`);
      const image = await scoped.getDirectoryHandle(`fd-${media.id}`);
      const handle = await image.getFileHandle('a.raw');
      const writer = await handle.createWritable();
      await writer.write(new Uint8Array(368_640).fill(0xff));
      await writer.close();
      const corrupt = await repo.discover(media);
      await scoped.removeEntry(`fd-${media.id}`, { recursive: true });
      const lost = await repo.discover(media);
      Object.defineProperty(navigator, 'locks', { value: undefined });
      const unsupported = await repo.discover(media);
      return { corrupt: corrupt.state, lost: lost.state, unsupported: unsupported.state };
    }, fixture);
    expect(states).toEqual({
      corrupt: 'unavailable',
      lost: 'unavailable',
      unsupported: 'unavailable',
    });
  } finally {
    await context.close();
  }
});

it('preserves the previous revision when a real Chromium renderer crashes before publishing the manifest', async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await open(page);
    const first = await save(page, 11, null);
    expect(first.revision).toBeDefined();
    void page
      .evaluate(
        async ({ config, revision }) => {
          const original = FileSystemFileHandle.prototype.createWritable;
          FileSystemFileHandle.prototype.createWritable = function (...args) {
            if (this.name.endsWith('.json')) {
              Object.assign(window, { readyToCrash: true });
              return new Promise(() => {});
            }
            return original.call(this, ...args);
          };
          const repo = new window.LocalMediaRepository(config.deploy, config.account);
          const bytes = new Uint8Array(368_640);
          bytes[1000] = 22;
          await repo.save(config.media, bytes.buffer, revision);
        },
        { config: fixture, revision: first.revision! },
      )
      .catch(() => undefined);
    await page.waitForFunction(() => Reflect.get(window, 'readyToCrash') === true);
    const client = await context.newCDPSession(page);
    const crashed = page.waitForEvent('crash');
    void client.send('Page.crash').catch(() => undefined);
    await crashed;

    const replacement = await context.newPage();
    await open(replacement);
    expect(
      await replacement.evaluate(
        async ({ deploy, account, media, revision }) => {
          const repo = new window.LocalMediaRepository(deploy, account);
          const interrupted = await repo.discover(media);
          if (interrupted.state !== 'unavailable' || interrupted.recoveryRevision !== revision)
            throw new Error('Expected the interrupted operation to require explicit recovery.');
          await repo.recover(media, revision);
          const restored = await repo.discover(media);
          return restored.state === 'available' ? new Uint8Array(restored.bytes)[1000] : null;
        },
        { deploy, account, media, revision: first.revision! },
      ),
    ).toBe(11);
  } finally {
    await context.close();
  }
});

it('deletes only the requested VM’s local disk and NVRAM, and refuses an active tab', async () => {
  const id = randomUUID();
  const disk: PersistentMedia = {
    kind: 'hard-disk',
    vmId: id,
    slot: 0,
    binding: 'a'.repeat(64),
    chs: [40, 2, 9, 512],
  };
  const neighbor: PersistentMedia = { ...disk, vmId: randomUUID() };
  const target: BrowserNvramTarget = {
    codec: PCX86_NVRAM_CODEC,
    vmId: id,
    definitionDigest: 'b9dab88ea3768d788dbac6feaa95b29f1610291742b0fc7e8fdcab99cdb46b2f',
    biosSha256: '834ce0ae3865e1be69c81eaedf32e7d663b4927c29dcea38748659bf15da4d43',
  };
  const nvram: BrowserNvram = {
    codec: target.codec,
    definitionDigest: target.definitionDigest,
    biosSha256: target.biosSha256,
    value: 1,
    sha256: '',
  };
  nvram.sha256 = createHash('sha256').update(nvramDigestInput(target, nvram)).digest('hex');
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await open(page);
    const result = await page.evaluate(
      async ({ fixture, disk, neighbor, target, nvram }) => {
        const repo = new window.LocalMediaRepository(fixture.deploy, fixture.account);
        const other = new window.LocalMediaRepository(fixture.deploy, fixture.otherAccount);
        const bytes = new Uint8Array(368_640).buffer;
        await repo.save(disk, bytes, null);
        await repo.save(neighbor, bytes, null);
        await repo.save(fixture.media, bytes, null);
        await other.save(disk, bytes, null);
        await repo.saveNvram({
          target,
          record: nvram,
          expected: null,
          attempt: crypto.randomUUID(),
        });
        const active = await navigator.locks.request(`emucat-workbench-lease-${disk.vmId}`, () =>
          repo.deleteVm(disk.vmId).then(
            () => 'incorrectly erased',
            (error: { code?: string }) => error.code,
          ),
        );
        await repo.deleteVm(disk.vmId);
        await repo.deleteVm(disk.vmId);
        return {
          active,
          disk: (await repo.discover(disk)).state,
          nvram: await repo.discoverNvram(target),
          neighbor: (await repo.discover(neighbor)).state,
          other: (await other.discover(disk)).state,
          personal: (await repo.discover(fixture.media)).state,
        };
      },
      { fixture, disk, neighbor, target, nvram },
    );
    expect(result).toEqual({
      active: 'conflict',
      disk: 'absent',
      nvram: null,
      neighbor: 'available',
      other: 'available',
      personal: 'available',
    });
  } finally {
    await context.close();
  }
});

it('clones, renames, exports, imports and deletes a personal floppy without changing the catalog original', async () => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const page = await context.newPage();
    await page.goto(`${host.url}/?localMedia=1`);
    const personal = page.getByRole('region', { name: 'Personal Floppy Library', exact: true });
    await page.getByRole('button', { name: 'Browse Media', exact: true }).click();
    const software = page.getByRole('region', { name: 'Media Browser', exact: true });
    await software.getByRole('combobox', { name: 'View', exact: true }).selectOption('images');
    await software.getByRole('row', { name: 'Synthetic original', exact: true }).click();
    await software.getByRole('button', { name: 'Create Writable Copy', exact: true }).click();
    const digest = () =>
      page.evaluate(() => (Reflect.get(window, 'originalDigest') as () => Promise<string>)());
    const before = await digest();
    await personal.getByRole('button', { name: 'Create Local Copy', exact: true }).click();
    const cloned = personal.getByRole('button', { name: /^Synthetic original copy · 360 KiB · / });
    const identity = (await cloned.innerText()).split(' · ').at(-1);
    await personal.getByRole('button', { name: 'Rename', exact: true }).click();
    await personal.getByLabel('Name', { exact: true }).fill('Renamed copy');
    await personal.getByRole('button', { name: 'Save Name', exact: true }).click();
    const renamed = personal.getByRole('button', { name: /^Renamed copy · 360 KiB · / });
    expect((await renamed.innerText()).split(' · ').at(-1)).toBe(identity);
    const pending = page.waitForEvent('download');
    await personal.getByRole('button', { name: 'Export Local Image', exact: true }).click();
    const download = await pending;
    const raw = await readFile(await download.path());
    expect(raw.equals(Buffer.alloc(368_640, 0x31))).toBe(true);

    await personal.getByRole('button', { name: 'Import RAW', exact: true }).click();
    await personal.getByLabel('Name', { exact: true }).fill('Renamed copy');
    const mislabeled = Buffer.from(raw);
    mislabeled.writeUInt32BE(0x504b0304);
    await personal.getByLabel('RAW floppy image', { exact: true }).setInputFiles({
      name: 'not-raw.img',
      mimeType: 'application/octet-stream',
      buffer: mislabeled,
    });
    await personal.getByRole('button', { name: 'Create Local Copy', exact: true }).click();
    await personal
      .getByText('Select a RAW image, not a compressed image or disk container.')
      .waitFor();
    await personal.getByLabel('RAW floppy image', { exact: true }).setInputFiles({
      name: 'round-trip.img',
      mimeType: 'application/octet-stream',
      buffer: raw,
    });
    await personal.getByRole('button', { name: 'Create Local Copy', exact: true }).click();
    await expect.poll(() => renamed.count()).toBe(2);
    page.once('dialog', (dialog) => dialog.accept());
    await personal.getByRole('button', { name: 'Delete Local Copy', exact: true }).click();
    await personal.getByText('The Local floppy was deleted.', { exact: true }).waitFor();
    await expect.poll(() => renamed.count()).toBe(1);
    expect(await digest()).toBe(before);

    const east = await personal.locator('.wb-resize-e').boundingBox();
    const originalWidth = (await personal.boundingBox())?.width;
    if (!east || !originalWidth) throw new Error('Expected the resizable personal library window.');
    await page.mouse.move(east.x + east.width / 2, east.y + east.height / 2);
    await page.mouse.down();
    await page.mouse.move(east.x + east.width / 2 + 60, east.y + east.height / 2);
    await page.mouse.up();
    await expect.poll(async () => (await personal.boundingBox())?.width).toBe(originalWidth + 60);
    await page.reload();
    await page
      .getByRole('region', { name: 'Media Bay', exact: true })
      .getByRole('button', { name: 'Personal Floppy Library', exact: true })
      .click();
    await expect.poll(async () => (await personal.boundingBox())?.width).toBe(originalWidth + 60);

    await page.goto(`${host.url}/?localMedia=other`);
    const bay = page.getByRole('region', { name: 'Media Bay', exact: true });
    await bay.getByRole('button', { name: 'Personal Floppy Library', exact: true }).click();
    await renamed.click();
    await personal.getByRole('combobox', { name: 'Drive', exact: true }).selectOption('1');
    await personal.getByRole('button', { name: 'Insert', exact: true }).click();
    await expect
      .poll(() => bay.getByLabel('Drive B media').textContent())
      .toContain('Renamed copy · personal');
    expect(
      await personal.getByRole('button', { name: 'Delete Local Copy', exact: true }).isDisabled(),
    ).toBe(true);
  } finally {
    await context.close();
  }
});

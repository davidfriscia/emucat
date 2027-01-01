import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ArchivedHardwareResponse, ArchivedHardwareSection } from '@emucat/contracts';
import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startServer, type HarnessServer } from './server';
import {
  adminVm,
  MASTER,
  SESSION,
  SNAP_A,
  SNAP_B,
  tree,
  VM_PATH,
} from './version-history-fixtures';
import { runVite } from './vite-build';

const dist = 'e2e/dist-app';
const shots = process.env.EMUCAT_BROWSER_SCREENSHOTS;
const endpoint = (id: string) => `${VM_PATH}/versions/${id}/hardware`;
let server: HarnessServer;
let browser: Browser;

const releases = ['4.2.1', '5.0', '5.1', '5.2', '5.3', '6.0', '7.0-beta'];

function descriptionFor(id: string, release: string): ArchivedHardwareResponse['description'] {
  if (id === SNAP_B) return null;
  const section = (
    id: string,
    title: string,
    device: string,
    fields: [string, string][],
  ): ArchivedHardwareSection => ({
    id,
    title,
    groups: [{ title: device, fields: fields.map(([label, value]) => ({ label, value })) }],
  });
  if (!releases.includes(release)) {
    return {
      documentVersion: 1,
      release,
      level: 'declared',
      profile: 'unsupported',
      sections: [
        section('declared', 'Declared configuration', 'Hardware settings', [
          ['machine', 'Declared; not interpreted'],
          ['mem_size', '2048'],
        ]),
      ],
    };
  }
  const master = id === MASTER;
  return {
    documentVersion: 1,
    release,
    level: 'staticallyResolved',
    profile: 'versionMatched',
    sections: [
      section(
        'machine',
        'Machine',
        'System',
        master
          ? [
              ['Machine', '[i430HX] ASUS P/I-P55T2P4'],
              ['Chipset', 'Intel 430HX'],
              ['Machine family', '[1996] Socket 7 (Dual Voltage)'],
              ['Processor', 'Intel Pentium'],
              ['Clock', '166.666666 MHz'],
              ['Memory', '32 MiB'],
              ['Multiplier', '2.5×'],
              ['FPU', 'Internal'],
            ]
          : [
              ['Machine', '[MCA] IBM PS/2 model 55SX'],
              ['Expansion buses', 'MCA'],
              ['Processor', 'Intel i386SX'],
              ['Clock', '16 MHz'],
              ['Memory', '2 MiB'],
            ],
      ),
      section('display', 'Display', 'Graphics adapter 1', [
        ['Device', master ? 'S3 Trio64 PCI (Phoenix)' : 'Integrated VGA'],
        ['Video memory', master ? '2 MiB' : 'Not known'],
      ]),
      section('input', 'Input devices', 'Keyboard 1', [['Device', 'PS/2 Keyboard']]),
      ...(master
        ? [
            section('display', 'Display', 'Graphics add-on 1', [
              ['Device', '3Dfx Voodoo Graphics'],
            ]),
            section('audio', 'Audio', 'Sound adapter 1', [
              ['Device', 'Sound Blaster 16'],
              ['Address', '0x220'],
              ['IRQ', 'IRQ 5'],
              ['Low DMA', 'DMA 1'],
              ['High DMA', 'DMA 5'],
            ]),
            section('network', 'Network', 'Network adapter 1', [
              ['Device', 'AMD PCnet-PCI II'],
              ['MAC address', 'Private value not shown'],
            ]),
            section('input', 'Input devices', 'Mouse 1', [['Device', 'Not known']]),
            section('ports', 'Ports', 'Serial and parallel ports', [
              ['COM 1', 'Yes'],
              ['COM 2', 'Yes'],
              ['COM 3', 'No'],
              ['LPT 1', 'Yes'],
            ]),
            section('disks', 'Hard disks', 'Hard disk 1', [
              ['Configuration', 'configured'],
              ['Bus', 'IDE'],
              ['Address', '0:0'],
              ['CHS', '8940 / 16 / 63'],
              ['Nominal capacity', '4505760 KiB'],
              ['Performance preset', '[2000] 7200 RPM'],
              ['Write protected', 'No'],
              ['Media', 'Referenced'],
            ]),
            section('drives', 'Floppy and optical drives', 'Floppy drive 1', [
              ['Configuration', 'configured'],
              ['Type', '3.5″ 1.44M'],
              ['Turbo', 'No'],
            ]),
            section('drives', 'Floppy and optical drives', 'Optical drive 1', [
              ['Configuration', 'configured'],
              ['Type', 'NEC CD-ROM DRIVE:280'],
              ['Bus', 'ATAPI'],
              ['Speed', '8×'],
            ]),
            section('drives', 'Floppy and optical drives', 'Floppy drive 2', [
              ['Configuration', 'disabled'],
              ['Type', 'None'],
              ['Check BPB', 'Yes'],
            ]),
            section('firmware', 'Firmware information', 'System BIOS', [
              ['Configured BIOS', 'Not known'],
              ['ROM requirements', 'Expected, not verified'],
            ]),
            section('firmware', 'Firmware information', 'System BIOS candidate', [
              ['Expected files', 'motherboard.bin'],
            ]),
          ]
        : []),
      section('controllers', 'Storage controllers', 'Hard disk controller 1', [
        ['Device', master ? 'Intel PIIX3 integrated IDE' : 'Integrated controller'],
      ]),
    ],
  };
}

beforeAll(async () => {
  runVite(['build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'warn']);
  server = await startServer(fileURLToPath(new URL(`../${dist}`, import.meta.url)), {
    fallback: 'index.html',
  });
  const route = (method: string, path: string, data: unknown) =>
    server.routes.set(`${method} ${path}`, () => data);
  route('GET', '/ready', { status: 'ready', checks: { database: 'ok', migrations: 'ok' } });
  route('GET', '/auth/session', SESSION);
  route('GET', '/setup/status', { setupRequired: false });
  route('GET', VM_PATH, adminVm('branches'));
  route('GET', `${VM_PATH}/versions`, tree('branches'));
  route('GET', `${VM_PATH}/operations`, {
    operations: [],
    retentionHours: 24,
    serverTime: new Date().toISOString(),
  });
  const response = (
    id: string,
    release: string,
    override: string | null = null,
  ): ArchivedHardwareResponse => ({
    versionId: id,
    context: { release, source: 'publication' },
    supportedReleases: releases,
    acquiredAt: id === SNAP_B ? null : '2027-01-01T09:00:00.000Z',
    issue: id === SNAP_B ? 'cfg_missing' : null,
    description: groupedDescription(id, override ?? release),
  });
  server.routes.set(`GET ${endpoint(MASTER)}`, ({ query }) =>
    response(MASTER, '5.3', query.get('release')),
  );
  server.routes.set(`GET ${endpoint(SNAP_A)}`, ({ query }) =>
    response(SNAP_A, '9.1', query.get('release')),
  );
  route('GET', endpoint(SNAP_B), response(SNAP_B, '5.3'));
  route('POST', `${endpoint(SNAP_B)}/refresh`, response(SNAP_B, '5.3'));
  const executablePath = process.env.EMUCAT_BROWSER_PATH;
  browser = executablePath
    ? await chromium.launch({ executablePath, headless: true })
    : await chromium
        .launch({ channel: 'msedge', headless: true })
        .catch(() => chromium.launch({ channel: 'chrome', headless: true }));
}, 180_000);

function groupedDescription(id: string, release: string) {
  const description = descriptionFor(id, release);
  if (!description) return null;
  const sections = new Map<string, ArchivedHardwareSection>();
  for (const section of description.sections) {
    const existing = sections.get(section.id);
    if (existing) existing.groups.push(...section.groups);
    else sections.set(section.id, section);
  }
  return { ...description, sections: [...sections.values()] };
}

afterAll(async () => {
  await browser?.close();
  await server?.close();
});

async function open(theme: 'light' | 'dark', width: number) {
  const page = await browser.newPage({
    viewport: { width, height: 950 },
    colorScheme: theme,
    locale: 'en-US',
  });
  await page.addInitScript((value) => localStorage.setItem('emucat.theme', value), theme);
  await page.goto(`${server.url}${VM_PATH}/hardware`);
  await page.getByRole('heading', { name: 'Hardware', exact: true }).waitFor();
  return page;
}

async function screenshot(page: Page, name: string) {
  if (!shots) return;
  await mkdir(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `c3d-r1-${name}.png`) });
}

it('shows the master and device settings in light theme, and allows read-only reinterpretation of an unsupported snapshot', async () => {
  const page = await open('light', 1440);
  try {
    const version = page.getByLabel('Archived version');
    const release = page.getByLabel('Interpretation version');
    await page
      .getByText(/ASUS P\/I-P55T2P4/)
      .first()
      .waitFor();
    expect(await version.inputValue()).toBe(MASTER);
    expect(await page.locator('html').getAttribute('data-bs-theme')).toBe('light');
    const top = await Promise.all(
      ['Archived version', 'Interpretation version'].map((name) =>
        page.getByLabel(name).evaluate((element) => element.getBoundingClientRect().bottom),
      ),
    );
    expect(top[0]).toBe(top[1]);
    expect(await page.getByRole('navigation', { name: 'Hardware categories' }).count()).toBe(0);
    expect(await page.getByText(/^166[.,]67 MHz$/).isVisible()).toBe(true);
    expect(await page.getByText('166.666666 MHz', { exact: true }).isVisible()).toBe(false);
    const diskCapacity = page.getByText(/4[.,]3 GiB/);
    expect(await diskCapacity.isVisible()).toBe(true);
    expect(
      await diskCapacity.evaluate((element) => element.getBoundingClientRect().bottom),
    ).toBeLessThan(950);
    expect(await page.getByText('Floppy drive 2', { exact: true }).isVisible()).toBe(false);
    await screenshot(page, 'master-light');
    const sound = page.locator('summary').filter({ hasText: 'Sound Blaster 16' });
    await sound.focus();
    await page.keyboard.press('Enter');
    await page.getByText('0x220', { exact: true }).waitFor();
    await screenshot(page, 'device-parameters-light');
    const allDetails = page.locator('.vm-admin details');
    for (const detail of await allDetails.all()) {
      if ((await detail.getAttribute('open')) === null) await detail.locator('summary').click();
    }
    const previousFields = groupedDescription(MASTER, '5.3')!
      .sections.flatMap((section) =>
        section.groups.flatMap((group) =>
          group.fields.map((field) => `${field.label}=${field.value}`),
        ),
      )
      .sort();
    const displayedFields = await page
      .locator('.hardware-fields > div')
      .evaluateAll((rows) =>
        rows
          .map(
            (row) =>
              `${row.querySelector('dt')?.textContent}=${row.querySelector('dd')?.textContent}`,
          )
          .sort(),
      );
    expect(displayedFields).toEqual(previousFields);
    expect(await page.getByText('Floppy drive 2', { exact: true }).isVisible()).toBe(true);
    await version.focus();
    await version.selectOption(SNAP_A);
    await page.getByText(/does not have a bundled profile/).waitFor();
    expect(await version.evaluate((element) => document.activeElement === element)).toBe(true);
    await screenshot(page, 'snapshot-unsupported-light');
    await release.selectOption('5.3');
    await page
      .getByText(/IBM PS\/2 model 55SX/)
      .first()
      .waitFor();
    await page.getByText(/Display override only/).waitFor();
    expect(await version.inputValue()).toBe(SNAP_A);
    await screenshot(page, 'snapshot-ps2-light');
    expect(
      server.requests.some(({ method, path }) => method === 'POST' && path.includes('/hardware')),
    ).toBe(false);
  } finally {
    await page.close();
  }
});

it('shows an unavailable CFG and refreshes the exact snapshot on a narrow dark viewport', async () => {
  const page = await open('dark', 390);
  try {
    const version = page.getByLabel('Archived version');
    await page
      .getByText(/ASUS P\/I-P55T2P4/)
      .first()
      .waitFor();
    expect(await page.locator('html').getAttribute('data-bs-theme')).toBe('dark');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      390,
    );
    await screenshot(page, 'master-dark-mobile');
    await version.selectOption(SNAP_B);
    await page.getByText('This archive has no root 86box.cfg.').waitFor();
    await Promise.all([
      page.waitForResponse(
        (r) => r.request().method() === 'POST' && r.url().endsWith(`${endpoint(SNAP_B)}/refresh`),
      ),
      page.getByRole('button', { name: 'Refresh', exact: true }).click(),
    ]);
    await page.getByText('This archive has no root 86box.cfg.').waitFor();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      390,
    );
    await screenshot(page, 'missing-cfg-dark-mobile');
  } finally {
    await page.close();
  }
});

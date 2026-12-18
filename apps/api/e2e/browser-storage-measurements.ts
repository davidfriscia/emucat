import { execFileSync } from 'node:child_process';
import type { Browser, Page } from 'playwright-core';

export async function sampleBrowserStorage(
  browser: Browser,
  page: Page,
): Promise<Record<string, number>> {
  const metrics: Record<string, number> = {
    testProcessRssAfterRestoreBytes: process.memoryUsage.rss(),
  };
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('Performance.enable');
    const heap = (await cdp.send('Performance.getMetrics')).metrics.find(
      ({ name }) => name === 'JSHeapUsedSize',
    );
    if (heap) metrics.rendererJsHeapAfterRestoreBytes = heap.value;
  } finally {
    await cdp.detach();
  }
  if (process.platform !== 'win32') return metrics;
  const browserCdp = await browser.newBrowserCDPSession();
  try {
    const { processInfo } = await browserCdp.send('SystemInfo.getProcessInfo');
    const processes = processInfo.filter(({ id }) => Number.isSafeInteger(id) && id > 0);
    if (!processes.length) return metrics;
    const samples = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Get-Process -Id ${processes.map(({ id }) => id).join(',')} -ErrorAction SilentlyContinue | ForEach-Object { "$($_.Id),$($_.WorkingSet64)" }`,
      ],
      { encoding: 'utf8', timeout: 20_000, windowsHide: true },
    );
    const memory = new Map(
      samples
        .trim()
        .split(/\r?\n/)
        .map((row) => {
          const [id, bytes] = row.split(',').map(Number);
          return [id, bytes] as const;
        }),
    );
    if (!processes.every(({ id }) => Number.isFinite(memory.get(id)))) return metrics;
    metrics.browserFamilyWorkingSetBytes = processes.reduce(
      (total, { id }) => total + (memory.get(id) ?? 0),
      0,
    );
    metrics.rendererWorkingSetSumBytes = processes
      .filter(({ type }) => type === 'renderer')
      .reduce((total, { id }) => total + (memory.get(id) ?? 0), 0);
  } finally {
    await browserCdp.detach();
  }
  return metrics;
}

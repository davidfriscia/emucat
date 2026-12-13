import { randomUUID } from 'node:crypto';
import {
  browserSoftwareScanReportSchema,
  browserSoftwareScanSettingsSchema,
  type BrowserSoftwareScanReport,
  type BrowserSoftwareScanSettings,
} from '@emucat/contracts';
import type { FastifyBaseLogger } from 'fastify';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import { ApiError } from '../../errors.js';
import { scanCatalog } from './catalog.js';
import { SoftwareFilesystem, softwareFsCode } from './filesystem.js';

function clock(timeZone: string) {
  const format = new Intl.DateTimeFormat('sv-SE', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  return (at: Date) => {
    const parts = format.formatToParts(at);
    const get = (type: Intl.DateTimeFormatPartTypes) =>
      parts.find((part) => part.type === type)?.value;
    return {
      day: `${get('year')}-${get('month')}-${get('day')}`,
      time: `${get('hour')}:${get('minute')}`,
    };
  };
}

export function scheduledDay(settings: BrowserSoftwareScanSettings, now: Date): string | null {
  if (!settings.enabled) return null;
  const { day, time } = clock(settings.timeZone)(now);
  return time >= settings.localTime ? day : null;
}

export function nextSoftwareScan(
  settings: BrowserSoftwareScanSettings,
  now: Date,
  recordedDay: string | null,
): string | null {
  if (!settings.enabled) return null;
  const local = clock(settings.timeZone);
  // Walk actual instants, not ambiguous wall times. Both DST folds share a day key.
  const start = Math.ceil(now.getTime() / 60_000) * 60_000;
  for (let index = 0; index < 3 * 1_440; index++) {
    const at = new Date(start + index * 60_000);
    const { day, time } = local(at);
    if (day !== recordedDay && time >= settings.localTime) return at.toISOString();
  }
  throw new Error('No future software scan instant found');
}

const emptyCounts = (): BrowserSoftwareScanReport['counts'] => ({
  discovered: 0,
  processed: 0,
  collections: 0,
  releases: 0,
  distributions: 0,
  sets: 0,
  newItems: 0,
  unchanged: 0,
  modified: 0,
  orphaned: 0,
  restored: 0,
  relocated: 0,
  unrecognized: 0,
  deferred: 0,
  errors: 0,
  warnings: 0,
});

interface ScanRow extends RowDataPacket {
  report: unknown;
  scheduledDay: string | null;
}

export class SoftwareScans {
  private occupied = false;
  private pending: Promise<void> | undefined;
  private activeId: string | undefined;
  private timer: NodeJS.Timeout | undefined;
  private ticking: Promise<void> | undefined;
  private closing = false;
  private initialized = false;

  constructor(
    readonly pool: Pool,
    readonly fs: SoftwareFilesystem,
    readonly log: FastifyBaseLogger,
  ) {}

  async serialized<T>(run: () => Promise<T>): Promise<T> {
    if (this.occupied)
      throw new ApiError(
        409,
        'software_library_busy',
        'A software library operation is already running',
      );
    this.occupied = true;
    try {
      return await run();
    } finally {
      this.occupied = false;
    }
  }

  async settings(): Promise<BrowserSoftwareScanSettings> {
    const [[row]] = await this.pool.execute<RowDataPacket[]>(
      'SELECT enabled, local_time, time_zone FROM browser_software_scan_settings WHERE id = 1',
    );
    if (!row) throw new Error('Software library schedule settings are missing');
    return browserSoftwareScanSettingsSchema.parse({
      enabled: Boolean(row.enabled),
      localTime: row.local_time,
      timeZone: row.time_zone,
    });
  }

  async updateSettings(settings: BrowserSoftwareScanSettings) {
    await this.pool.execute(
      'UPDATE browser_software_scan_settings SET enabled = ?, local_time = ?, time_zone = ? WHERE id = 1',
      [settings.enabled, settings.localTime, settings.timeZone],
    );
    return settings;
  }

  private async lastScheduledDay() {
    const [[row]] = await this.pool.execute<ScanRow[]>(
      'SELECT CAST(scheduled_day AS CHAR) AS scheduledDay FROM browser_software_scans WHERE scheduled_day IS NOT NULL ORDER BY scheduled_day DESC LIMIT 1',
    );
    return row?.scheduledDay ?? null;
  }

  async overview() {
    const available = await this.fs.rootFingerprint().then(
      () => true,
      (error: unknown) => {
        this.log.debug({ code: softwareFsCode(error) }, 'Software library repository unavailable');
        return false;
      },
    );
    const [settings, scheduled, [rows], [[totals]]] = await Promise.all([
      this.settings(),
      this.lastScheduledDay(),
      this.pool.execute<ScanRow[]>(`SELECT report FROM browser_software_scans
        ORDER BY CASE WHEN scheduled_day IS NOT NULL AND scheduled_day = (
          SELECT MAX(scheduled_day) FROM browser_software_scans
        ) THEN 0 ELSE 1 END, started_at DESC, id DESC LIMIT 30`),
      this.pool.execute<RowDataPacket[]>(`SELECT
        COUNT(CASE WHEN r.kind = 'title' THEN 1 END) AS collections,
        COUNT(CASE WHEN r.kind = 'release' THEN 1 END) AS releases,
        COUNT(CASE WHEN r.kind = 'distribution' THEN 1 END) AS distributions,
        COUNT(CASE WHEN r.kind = 'set' THEN 1 END) AS sets,
        COUNT(CASE WHEN r.kind = 'image' THEN 1 END) AS items,
        COUNT(CASE WHEN l.availability = 'available' THEN 1 END) AS available,
        COUNT(CASE WHEN l.availability = 'orphaned' THEN 1 END) AS orphaned,
        COUNT(CASE WHEN l.availability = 'modified' THEN 1 END) AS modified,
        COUNT(CASE WHEN l.diagnostic IN ('ambiguous','unrecognized','inconsistent') THEN 1 END) AS unrecognized
        FROM browser_software_records r JOIN browser_software_locations l ON l.record_id = r.id`),
    ]);
    const scans = rows
      .map(({ report }) => this.decode(report))
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    if (scans.some(({ id, status }) => id === this.activeId && status !== 'running'))
      await this.pending;
    return {
      root: this.fs.root,
      available,
      settings,
      totals,
      nextScanAt: nextSoftwareScan(settings, new Date(), scheduled),
      scans,
    };
  }

  private decode(report: unknown) {
    return browserSoftwareScanReportSchema.parse(
      typeof report === 'string' ? JSON.parse(report) : report,
    );
  }

  async start(verify: boolean, day: string | null = null): Promise<BrowserSoftwareScanReport> {
    if (this.occupied || this.closing)
      throw new ApiError(
        409,
        'software_library_busy',
        'A software library operation is already running or shutting down',
      );
    this.occupied = true;
    const report: BrowserSoftwareScanReport = {
      id: randomUUID(),
      trigger: day ? 'scheduled' : 'manual',
      status: 'running',
      startedAt: new Date().toISOString(),
      endedAt: null,
      durationMs: null,
      counts: emptyCounts(),
      messages: [],
    };
    try {
      await this.pool.execute(
        'INSERT INTO browser_software_scans (id, trigger_source, scheduled_day, status, report) VALUES (?, ?, ?, ?, ?)',
        [report.id, report.trigger, day, report.status, JSON.stringify(report)],
      );
    } catch (error) {
      this.occupied = false;
      throw error;
    }
    const initial = structuredClone(report);
    this.activeId = report.id;
    this.pending = this.run(report, verify)
      .catch((error: unknown) => {
        this.log.error(
          { code: softwareFsCode(error), operationId: report.id },
          'Could not persist software scan report',
        );
      })
      .finally(() => {
        this.occupied = false;
        this.activeId = undefined;
        this.pending = undefined;
      });
    return initial;
  }

  private async run(report: BrowserSoftwareScanReport, verify: boolean) {
    const checkpoint = async () => {
      await this.pool.execute('UPDATE browser_software_scans SET report = ? WHERE id = ?', [
        JSON.stringify(report),
        report.id,
      ]);
    };
    try {
      report.status = await scanCatalog(this.pool, this.fs, report, verify, checkpoint);
    } catch (error) {
      const code = softwareFsCode(error) ?? 'scan_failed';
      report.status = 'failed';
      report.counts.errors++;
      report.messages = [...report.messages.slice(0, 99), `Scan failed: ${code}`];
      this.log.warn({ code, operationId: report.id }, 'Software library scan failed');
    }
    await this.pool
      .execute(
        `DELETE FROM browser_software_scans WHERE ended_at IS NOT NULL AND id NOT IN (
        SELECT id FROM (SELECT id FROM browser_software_scans
          ORDER BY CASE WHEN scheduled_day IS NOT NULL AND scheduled_day = (
            SELECT MAX(scheduled_day) FROM browser_software_scans
          ) THEN 0 ELSE 1 END, started_at DESC, id DESC LIMIT 30) recent
      )`,
      )
      .catch((error: unknown) => {
        this.log.error(
          { code: softwareFsCode(error), operationId: report.id },
          'Could not prune old software scan reports',
        );
      });
    await this.finish(report);
  }

  private async finish(report: BrowserSoftwareScanReport) {
    const end = new Date();
    report.endedAt = end.toISOString();
    report.durationMs = Math.max(0, end.getTime() - Date.parse(report.startedAt));
    await this.pool.execute(
      'UPDATE browser_software_scans SET status = ?, ended_at = ?, report = ? WHERE id = ?',
      [report.status, end, JSON.stringify(report), report.id],
    );
  }

  private async recoverInterrupted() {
    const [interrupted] = await this.pool.execute<ScanRow[]>(
      "SELECT report FROM browser_software_scans WHERE status = 'running'",
    );
    for (const { report: stored } of interrupted) {
      const report = this.decode(stored);
      report.status = 'failed';
      report.counts.errors++;
      report.messages = [...report.messages.slice(0, 99), 'Scan interrupted by API restart'];
      await this.finish(report);
    }
    this.initialized = true;
  }

  schedule() {
    const tick = () => {
      if (this.occupied || this.ticking || this.closing) return;
      this.ticking = this.runTick().finally(() => {
        this.ticking = undefined;
      });
    };
    this.timer = setInterval(tick, 30_000).unref();
    tick();
  }

  private async runTick() {
    try {
      if (!this.initialized) await this.recoverInterrupted();
      const day = scheduledDay(await this.settings(), new Date());
      if (day && day !== (await this.lastScheduledDay()) && !this.occupied && !this.closing) {
        await this.start(false, day);
      }
    } catch (error) {
      if (softwareFsCode(error) !== 'ER_DUP_ENTRY') {
        this.log.error({ code: softwareFsCode(error) }, 'Software library scheduler check failed');
      }
    }
  }

  async close() {
    this.closing = true;
    if (this.timer) clearInterval(this.timer);
    await this.ticking;
    await this.pending;
  }
}

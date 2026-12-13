import type { BrowserSoftwareScanReport } from '@emucat/contracts';
import { useEffect, useState, type FormEvent } from 'react';
import {
  browserSoftwareOverview,
  saveBrowserSoftwareScanSettings,
  startBrowserSoftwareScan,
} from '../api';
import { FormError } from '../components/States';

type Overview = Awaited<ReturnType<typeof browserSoftwareOverview>>;
const formatDate = (value: string | null, zone: string) =>
  value
    ? new Intl.DateTimeFormat(undefined, {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: zone,
      }).format(new Date(value))
    : 'Not scheduled';
const label = (value: string) =>
  value.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (char) => char.toUpperCase());

export function SoftwareLibraryOverview({
  revision,
  onScanned,
}: {
  revision: number;
  onScanned: () => void;
}) {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [selected, select] = useState<string | null>(null);
  const [settings, showSettings] = useState(false);
  const [reports, showReports] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [refresh, setRefresh] = useState(0);
  const latest = overview?.scans[0];
  const active = overview?.scans.some(({ status }) => status === 'running') ?? false;
  const scheduled = overview?.scans.find(({ trigger }) => trigger === 'scheduled');

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let previouslyRunning = false;
    const load = async () => {
      try {
        const next = await browserSoftwareOverview(controller.signal);
        if (controller.signal.aborted) return;
        const running = next.scans.some(({ status }) => status === 'running');
        setOverview(next);
        if (previouslyRunning && !running) onScanned();
        previouslyRunning = running;
        timer = setTimeout(() => void load(), running ? 1000 : 15_000);
      } catch (failure) {
        if (!controller.signal.aborted) setError(failure);
      }
    };
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [revision, refresh, onScanned]);

  const run = async (verify: boolean) => {
    setError(null);
    setBusy(true);
    try {
      const scan = await startBrowserSoftwareScan(verify);
      select(scan.id);
      showReports(true);
      onScanned();
    } catch (failure) {
      setError(failure);
    } finally {
      setRefresh((value) => value + 1);
      setBusy(false);
    }
  };
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setError(null);
    setBusy(true);
    try {
      await saveBrowserSoftwareScanSettings({
        enabled: form.has('enabled'),
        localTime: String(form.get('localTime')),
        timeZone: String(form.get('timeZone')),
      });
      showSettings(false);
      setRefresh((value) => value + 1);
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  };
  const report = overview?.scans.find(({ id }) => id === selected) ?? latest;
  return (
    <section className="card card-body mb-3" aria-label="Software library overview">
      <FormError error={error} />
      {overview ? (
        <>
          <dl className="d-flex flex-wrap gap-3 mb-2">
            {Object.entries(overview.totals).map(([key, value]) => (
              <div key={key}>
                <dt>{label(key)}</dt>
                <dd>{value.toLocaleString()}</dd>
              </div>
            ))}
          </dl>
          <p>
            {overview.available ? 'Repository available' : 'Repository unavailable'} ·{' '}
            <code>{overview.root}</code>
          </p>
          <p role="status">
            {active
              ? 'Scan running'
              : latest
                ? `Last scan: ${label(latest.status)} · ${formatDate(latest.startedAt, overview.settings.timeZone)}`
                : 'No scans yet'}
            {' · Next automatic scan: '}
            {formatDate(overview.nextScanAt, overview.settings.timeZone)}
            {scheduled &&
              ` · Previous automatic scan: ${formatDate(scheduled.startedAt, overview.settings.timeZone)}`}
          </p>
          <div className="d-flex flex-wrap gap-2">
            <button
              type="button"
              className="btn btn-primary"
              disabled={active || busy}
              onClick={() => void run(false)}
            >
              Scan Library
            </button>
            <button
              type="button"
              className="btn btn-outline-secondary"
              disabled={active || busy}
              onClick={() => void run(true)}
            >
              Verify all
            </button>
            <button
              type="button"
              className="btn btn-outline-secondary"
              aria-expanded={reports}
              onClick={() => showReports(!reports)}
            >
              Scan reports
            </button>
            <button
              type="button"
              className="btn btn-outline-secondary"
              aria-expanded={settings}
              onClick={() => showSettings(!settings)}
            >
              Settings
            </button>
          </div>
          {settings && (
            <form className="mt-3" onSubmit={(event) => void save(event)}>
              <fieldset disabled={busy} className="d-flex gap-2 align-items-end flex-wrap">
                <label>
                  <input
                    name="enabled"
                    type="checkbox"
                    defaultChecked={overview.settings.enabled}
                  />{' '}
                  Automatic scan
                </label>
                <label>
                  Scheduled time
                  <input
                    className="form-control"
                    type="time"
                    name="localTime"
                    required
                    defaultValue={overview.settings.localTime}
                  />
                </label>
                <label>
                  Time zone
                  <input
                    className="form-control"
                    name="timeZone"
                    maxLength={80}
                    required
                    defaultValue={overview.settings.timeZone}
                  />
                </label>
                <button className="btn btn-primary" type="submit">
                  Save settings
                </button>
              </fieldset>
            </form>
          )}
          {reports && (
            <div className="mt-3">
              <label>
                Scan report
                <select
                  className="form-select"
                  value={report?.id ?? ''}
                  disabled={!report}
                  onChange={(event) => select(event.target.value)}
                >
                  {!report && <option value="">No scans yet</option>}
                  {overview.scans.map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {formatDate(entry.startedAt, overview.settings.timeZone)} ·{' '}
                      {label(entry.trigger)} · {label(entry.status)}
                    </option>
                  ))}
                </select>
              </label>
              {report && <ScanReport report={report} />}
            </div>
          )}
        </>
      ) : (
        <button
          type="button"
          className="btn btn-outline-secondary align-self-start"
          onClick={() => setRefresh((value) => value + 1)}
        >
          Refresh scan status
        </button>
      )}
    </section>
  );
}

function ScanReport({ report }: { report: BrowserSoftwareScanReport }) {
  return (
    <div className="mt-2">
      <p className="text-body-secondary">
        {report.id} ·{' '}
        {report.durationMs === null ? 'In progress' : `${Math.round(report.durationMs / 1000)} s`}
      </p>
      <dl className="d-flex flex-wrap gap-3">
        {Object.entries(report.counts).map(([key, value]) => (
          <div key={key}>
            <dt>{label(key)}</dt>
            <dd>{value.toLocaleString()}</dd>
          </div>
        ))}
      </dl>
      {!!report.messages.length && (
        <details>
          <summary>Errors and warnings</summary>
          <ul>
            {report.messages.map((text, index) => (
              <li key={`${index}:${text}`}>{text}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

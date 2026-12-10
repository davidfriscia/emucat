import {
  constructionQualificationBatchSchema,
  MAX_QUALIFICATION_PACKAGE_BYTES,
  type ConstructionQualificationBatch,
  type ConstructionQualificationReport,
} from '@emucat/contracts';
import { useState } from 'react';
import { dryRunConstructionQualification, publishConstructionQualification } from '../../api';
import { hardwareFamilyLabel, qualificationLabel } from '../../browser-hardware-labels';
import { FormError } from '../../components/States';

const actions = {
  unchanged: 'Unchanged',
  'would-downgrade': 'Conflict: would downgrade',
  'review-changed': 'Conflict: newer or different review',
  'published-review': 'Qualification recorded',
  'ready-for-approval': 'Record qualification',
};

function QualificationReport({ report }: { report: ConstructionQualificationReport }) {
  return (
    <>
      <p className="text-break">
        Verified package SHA-256: <code>{report.packageSha256}</code>
      </p>
      {report.verified && (
        <p className="alert alert-success" role="status">
          Final verification passed: all {report.entries.length} qualifications and{' '}
          {report.revisions.length} hardware revisions are published.
        </p>
      )}
      {!report.verified && report.canPublish && (
        <p className="alert alert-info" role="status">
          Dry run passed. Review the proposed qualifications and revision changes before approving.
        </p>
      )}
      {!report.verified && !report.canPublish && (
        <p className="alert alert-warning" role="status">
          Publication blocked. Resolve the conflicts and run a new dry run.
        </p>
      )}
      {report.conflicts.length > 0 && (
        <ul>
          {report.conflicts.map(({ scope, message }) => (
            <li key={scope}>{message}</li>
          ))}
        </ul>
      )}
      <h3 className="h5">Configurations ({report.entries.length})</h3>
      <div className="table-responsive">
        <table className="table">
          <thead>
            <tr>
              <th scope="col">Hardware</th>
              <th scope="col">Qualification</th>
              <th scope="col">Operation</th>
            </tr>
          </thead>
          <tbody>
            {report.entries.map((entry) => (
              <tr key={entry.scope}>
                <td>
                  <strong>{entry.title}</strong>
                  <div>
                    {hardwareFamilyLabel(entry.family)} · {entry.profileTitle} · Rev.{' '}
                    {entry.revision}
                  </div>
                  <details>
                    <summary>Technical identifiers</summary>
                    <div className="text-break">
                      <code>{entry.scope}</code>
                    </div>
                    <div className="text-break">
                      Definition: <code>{entry.definitionDigest}</code>
                    </div>
                    <div className="text-break">
                      Evidence: <code>{entry.evidenceSha256}</code>
                    </div>
                    <div>Previous review: {entry.previousReview ?? 'None'}</div>
                  </details>
                </td>
                <td>{qualificationLabel(entry.qualification)}</td>
                <td>{actions[entry.action]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h3 className="h5">Hardware revisions ({report.revisions.length})</h3>
      <p>
        Publishing a revision changes its lifecycle for every configuration it contains. It does not
        qualify any other configuration.
      </p>
      <div className="table-responsive">
        <table className="table">
          <thead>
            <tr>
              <th scope="col">Hardware revision</th>
              <th scope="col">Operation</th>
              <th scope="col">Scope</th>
            </tr>
          </thead>
          <tbody>
            {report.revisions.map((revision) => (
              <tr key={`${revision.profileId}/${revision.revision}`}>
                <td>
                  <strong>{revision.title}</strong> · Rev. {revision.revision}
                  <div>{hardwareFamilyLabel(revision.family)}</div>
                  <details>
                    <summary>Technical identifier</summary>
                    <code>{revision.profileId}</code>
                  </details>
                </td>
                <td>
                  {revision.action === 'publish'
                    ? 'Draft → publish'
                    : revision.action === 'published'
                      ? 'Published'
                      : 'Already published'}
                </td>
                <td>
                  {revision.approvedConfigurations} in package; {revision.otherConfigurations} other
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

export function QualificationManagement() {
  const [file, setFile] = useState<File | null>(null);
  const [review, setReview] = useState<{
    evidence: ConstructionQualificationBatch;
    report: ConstructionQualificationReport;
  } | null>(null);
  const [approved, setApproved] = useState(false);
  const [busy, setBusy] = useState<'dry-run' | 'publish' | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [unconfirmed, setUnconfirmed] = useState(false);

  async function dryRun() {
    if (!file || busy) return;
    setApproved(false);
    setReview(null);
    setBusy('dry-run');
    setError(null);
    try {
      if (file.size > MAX_QUALIFICATION_PACKAGE_BYTES)
        throw new Error('Choose a qualification evidence package no larger than 1 MiB.');
      const evidence = constructionQualificationBatchSchema.parse(JSON.parse(await file.text()));
      const report = await dryRunConstructionQualification(evidence);
      setReview({ evidence, report });
      setUnconfirmed(false);
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(null);
    }
  }

  async function publish() {
    if (!review?.report.canPublish || !approved || busy) return;
    setBusy('publish');
    setApproved(false);
    setError(null);
    try {
      const report = await publishConstructionQualification(review.evidence, review.report);
      if (
        !report.verified ||
        report.packageSha256 !== review.report.packageSha256 ||
        report.revisionImpactSha256 !== review.report.revisionImpactSha256
      )
        throw new Error(
          'The server did not confirm the requested final state for the approved package and revisions.',
        );
      setReview({ evidence: review.evidence, report });
    } catch (failure) {
      setError(failure);
      setReview(null);
      setUnconfirmed(true);
    } finally {
      setBusy(null);
    }
  }

  return (
    <section aria-labelledby="qualification-management">
      <h2 className="h4" id="qualification-management">
        Qualification Management
      </h2>
      <p>
        Review an exact ABI 3 qualification evidence package. A dry run checks the target without
        publishing anything.
      </p>
      <fieldset disabled={busy !== null} className="mb-3">
        <label className="form-label" htmlFor="qualification-package">
          Qualification evidence package
        </label>
        <input
          id="qualification-package"
          type="file"
          accept=".json,application/json"
          className="form-control mb-2"
          onChange={(event) => {
            setFile(event.target.files?.[0] ?? null);
            setReview(null);
            setApproved(false);
            setError(null);
          }}
        />
        <button
          type="button"
          className="btn btn-outline-primary"
          disabled={!file}
          onClick={() => void dryRun()}
        >
          Run dry run
        </button>
      </fieldset>
      {busy && (
        <p role="status">
          {busy === 'publish' ? 'Publishing and verifying the batch…' : 'Verifying evidence…'}
        </p>
      )}
      <FormError error={error} />
      {unconfirmed && (
        <p className="alert alert-warning" role="status">
          Publication was not confirmed. Run a dry run with the same package to check the actual
          state before approving any remaining work.
        </p>
      )}
      {review && <QualificationReport report={review.report} />}
      {review?.report.canPublish && (
        <fieldset disabled={busy !== null}>
          <label className="form-check mb-2">
            <input
              type="checkbox"
              className="form-check-input"
              checked={approved}
              onChange={(event) => setApproved(event.target.checked)}
            />
            <span className="form-check-label">
              I approve this exact package digest and the listed revision changes.
            </span>
          </label>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!approved}
            onClick={() => void publish()}
          >
            Publish approved batch
          </button>
        </fieldset>
      )}
    </section>
  );
}

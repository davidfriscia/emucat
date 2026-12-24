//! Control messages and direct SFTP for administrator-authorized emulator package operations.

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use reqwest::{Client, Method, Url, header::HeaderValue};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

use crate::credentials::Secret;
use crate::emulator_package::{self, ARCHIVE_MAX, EXPANDED_MAX, FILES_MAX, PackageMetadata};
use crate::protocol::{PROTOCOL_VERSION, RepositoryConfigSummary};
use crate::repository::{
    ArchiveRepository, CancelFlag, RepositoryError, RepositoryErrorKind, RepositoryKey,
    RepositoryResult,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Import,
    Verify,
    Delete,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Pending,
    Prepared,
    Succeeded,
    Cancelled,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Operation {
    pub id: Uuid,
    pub kind: Kind,
    pub state: State,
    pub agent_id: Uuid,
    pub repository_id: Uuid,
    pub package: Option<PackageMetadata>,
    pub workflow: Option<Workflow>,
    #[serde(default)]
    pub transport_parity: bool,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Workflow {
    pub phase: String,
    pub run_id: Uuid,
    pub source: Option<String>,
    pub review: Option<Review>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Review {
    pub package_id: String,
}

pub type Progress =
    Arc<dyn Fn(&'static str, Option<&'static str>, Option<(u64, u64)>) + Send + Sync>;

pub struct PackageApi {
    client: Client,
    base: Url,
    credential: HeaderValue,
    agent_id: Uuid,
}

impl PackageApi {
    pub fn new(base: Url, credential: &Secret, agent_id: Uuid) -> Result<Self, String> {
        let client = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(30))
            .build()
            .map_err(|error| error.without_url().to_string())?;
        let mut credential = HeaderValue::from_str(&format!("Bearer {}", credential.expose()))
            .map_err(|_| "Invalid paired credential")?;
        credential.set_sensitive(true);
        Ok(Self {
            client,
            base,
            credential,
            agent_id,
        })
    }

    async fn send(&self, id: Uuid, action: Option<(&str, Value)>) -> Result<Operation, String> {
        let mut url = self.base.clone();
        let mut path = url.path_segments_mut().map_err(|_| "Invalid API address")?;
        path.pop_if_empty()
            .extend(["api", "v1", "agent", "emulator-package-operations"])
            .push(&id.to_string());
        if let Some((action, _)) = &action {
            path.push(action);
        }
        drop(path);
        let mut request = self
            .client
            .request(
                if action.is_some() {
                    Method::POST
                } else {
                    Method::GET
                },
                url,
            )
            .header(reqwest::header::AUTHORIZATION, self.credential.clone())
            .header("x-emucat-protocol-version", PROTOCOL_VERSION)
            .header("x-emucat-package-version", "1");
        if let Some((_, body)) = action {
            request = request.json(&body);
        }
        let mut response = request
            .send()
            .await
            .map_err(|error| error.without_url().to_string())?;
        let status = response.status();
        let mut bytes = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|e| e.without_url().to_string())?
        {
            if bytes.len() + chunk.len() > 16_384 {
                return Err("Package API response exceeded its limit".into());
            }
            bytes.extend_from_slice(&chunk);
        }
        if !status.is_success() {
            let value = serde_json::from_slice::<Value>(&bytes).ok();
            let code = value
                .as_ref()
                .and_then(|v| v.pointer("/error/code"))
                .and_then(Value::as_str)
                .filter(|code| {
                    code.len() <= 80 && code.bytes().all(|b| b.is_ascii_lowercase() || b == b'_')
                });
            return Err(format!(
                "Package API returned {status}{}",
                code.map(|code| format!(" ({code})")).unwrap_or_default()
            ));
        }
        let result: Operation = serde_json::from_slice(&bytes)
            .map_err(|e| format!("Invalid package API response: {e}"))?;
        if result.id != id || result.agent_id != self.agent_id {
            return Err("Package operation identity mismatch".into());
        }
        Ok(result)
    }

    pub async fn get(&self, id: Uuid) -> Result<Operation, String> {
        self.send(id, None).await
    }

    pub async fn report(&self, id: Uuid, run_id: Uuid, update: Value) -> Result<(), String> {
        self.send(
            id,
            Some(("report", json!({ "runId": run_id, "update": update }))),
        )
        .await
        .map(|_| ())
    }

    pub async fn execute(
        &self,
        plan: &Operation,
        repository: &dyn ArchiveRepository,
        configuration: Option<RepositoryConfigSummary>,
        local: Option<(&Path, &PackageMetadata)>,
        cancel: &CancelFlag,
    ) -> Result<Operation, String> {
        let report: Progress = Arc::new(|_, _, _| {});
        self.execute_reporting(plan, repository, configuration, local, cancel, &report)
            .await
    }

    pub async fn execute_reporting(
        &self,
        plan: &Operation,
        repository: &dyn ArchiveRepository,
        configuration: Option<RepositoryConfigSummary>,
        local: Option<(&Path, &PackageMetadata)>,
        cancel: &CancelFlag,
        progress: &Progress,
    ) -> Result<Operation, String> {
        let claimed = self
            .send(
                plan.id,
                Some((
                    "claim",
                    json!({
                        "repository": configuration, "package": if plan.kind == Kind::Import {
                            local.map(|(_, metadata)| metadata).or(plan.package.as_ref())
                        } else { None },
                    }),
                )),
            )
            .await?;
        if claimed.kind != plan.kind || claimed.repository_id != plan.repository_id {
            return Err("Package operation changed during authorization".into());
        }
        if claimed.state == State::Succeeded {
            return Ok(claimed);
        } // Existing manifest, no bytes transferred.
        if claimed.state != State::Prepared {
            return Err("Package operation was not authorized".into());
        }
        let expected = claimed.package.as_ref().ok_or("Missing package identity")?;
        if let Some((_, candidate)) = local
            && expected != candidate
        {
            return Err("Locally verified ZIP does not match the reserved archive".into());
        }
        match transfer(
            &claimed,
            repository,
            local.map(|(path, _)| path),
            cancel,
            progress,
        )
        .await
        {
            Ok(mut result) => {
                if claimed.transport_parity {
                    result["transport"] = json!(transport_label(repository));
                }
                progress("registering", Some(transport_label(repository)), None);
                let receipt = self.send(plan.id, Some(("complete", result))).await?;
                if receipt.state != State::Succeeded {
                    return Err("No package commit receipt; retry this operation ID".into());
                }
                Ok(receipt)
            }
            Err(error) => {
                let code = match error.kind {
                    RepositoryErrorKind::HashMismatch | RepositoryErrorKind::NotFound => {
                        "verification_failed"
                    }
                    RepositoryErrorKind::AlreadyExists | RepositoryErrorKind::Protocol => {
                        "repository_conflict"
                    }
                    _ => "sftp_unavailable",
                };
                let mut failure = json!({ "result": "failed", "code": code });
                if claimed.transport_parity {
                    failure["diagnostic"] = json!(error.kind.code());
                }
                let sent = self.send(plan.id, Some(("complete", failure))).await;
                let detail = sent
                    .err()
                    .map(|message| format!("; could not report status: {message}"))
                    .unwrap_or_default();
                Err(format!(
                    "{error}{detail}. Retry or reconcile operation {}",
                    plan.id
                ))
            }
        }
    }
}

fn transport_label(repository: &dyn ArchiveRepository) -> &'static str {
    match repository.transport() {
        crate::repository::RepositoryTransport::Sftp => "sftp",
        crate::repository::RepositoryTransport::Relay => "relay",
    }
}

/// Verify only the authorized object; a matching final ZIP is the upload receipt after an interruption.
pub async fn transfer(
    plan: &Operation,
    repository: &dyn ArchiveRepository,
    local: Option<&Path>,
    cancel: &CancelFlag,
    report: &Progress,
) -> RepositoryResult<Value> {
    use RepositoryErrorKind as Error;
    let invalid = |message| RepositoryError::new(Error::Protocol, message);
    if plan.state != State::Prepared {
        return Err(invalid("Package work requires a prepared operation"));
    }

    if cancel.is_cancelled() {
        return Err(RepositoryError::cancelled());
    }
    let pkg = plan
        .package
        .as_ref()
        .ok_or_else(|| invalid("Missing package identity"))?;
    if pkg.format_version != 1
        || pkg.architecture != "x64"
        || !emulator_package::is_digest(&pkg.archive_sha256)
        || !(1..=ARCHIVE_MAX).contains(&pkg.archive_size_bytes)
        || !(1..=EXPANDED_MAX).contains(&pkg.expanded_size_bytes)
        || !(2..=FILES_MAX).contains(&pkg.file_count)
    {
        return Err(invalid("Invalid package metadata"));
    }
    let key = RepositoryKey::package_archive(&pkg.package_id)
        .map_err(|_| invalid("Invalid package ID"))?;
    let staging = RepositoryKey::package_staging(plan.id);
    report("connecting", None, None);
    let exists = repository.stat(&key).await?.is_some();
    let transport = transport_label(repository);
    let progress = |phase| {
        let report = Arc::clone(report);
        Arc::new(move |done, total| report(phase, Some(transport), Some((done, total))))
            as crate::repository::ProgressFn
    };
    let verify = |object| {
        report("verifying", Some(transport), None);
        repository.verify(
            object,
            pkg.archive_size_bytes,
            &pkg.archive_sha256,
            progress("verifying"),
            cancel,
        )
    };
    match plan.kind {
        Kind::Import => {
            if !exists {
                let staged = if repository.stat(&staging).await?.is_some() {
                    match verify(&staging).await {
                        Ok(_) => true,
                        Err(error)
                            if matches!(error.kind, Error::HashMismatch | Error::NotFound) =>
                        {
                            false
                        }
                        Err(error) => return Err(error),
                    }
                } else {
                    false
                };
                if !staged {
                    let local =
                        local.ok_or_else(|| invalid("The reserved local ZIP is missing"))?;
                    eprintln!("Uploading and verifying package staging object...");
                    report("uploading", Some(transport), None);
                    repository
                        .upload(&staging, local, progress("uploading"), cancel)
                        .await?;
                    verify(&staging).await?;
                }
                if cancel.is_cancelled() {
                    return Err(RepositoryError::cancelled());
                }
                if let Err(failure) = repository.publish(&staging, &key).await
                    && repository.stat(&key).await?.is_none()
                {
                    return Err(failure);
                }
            }
            eprintln!("Verifying the immutable repository object...");
            verify(&key).await?;
            repository.delete(&staging).await?;
        }
        Kind::Verify => {
            verify(&key).await?;
        }
        Kind::Delete => {
            if exists {
                verify(&key).await?;
                if cancel.is_cancelled() {
                    return Err(RepositoryError::cancelled());
                }
                repository.delete(&key).await?;
            }
            if repository.stat(&key).await?.is_some() {
                return Err(invalid("Package still exists after deletion"));
            }
            return Ok(json!({ "result": "deleted" }));
        }
    }
    Ok(
        json!({ "result": "verified", "archiveSha256": pkg.archive_sha256, "archiveSizeBytes": pkg.archive_size_bytes }),
    )
}

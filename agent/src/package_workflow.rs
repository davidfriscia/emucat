//! A WebSocket wake-up runs one durable package operation on the paired workstation.

use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf, Prefix};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde_json::{Value, json};
use tokio::sync::watch;
use uuid::Uuid;

use crate::config::TransportMode;
use crate::emulator_package as package;
use crate::package_operation::{Kind, Operation, PackageApi, Progress, State, Workflow};
use crate::registration::RepositoryProvider;
use crate::repository::CancelFlag;
use crate::sftp::ConfiguredRepositories;

pub struct PackageWorker {
    api: PackageApi,
    repositories: ConfiguredRepositories,
    state: PathBuf,
    configured_executable: Option<PathBuf>,
    busy: AtomicBool,
}

struct Failure {
    code: &'static str,
    message: String,
}

fn fail(code: &'static str) -> impl FnOnce(package::PackageError) -> Failure {
    move |error| Failure {
        code,
        message: error.to_string(),
    }
}

impl PackageWorker {
    pub fn new(
        api: PackageApi,
        repositories: ConfiguredRepositories,
        state: PathBuf,
        configured_executable: Option<PathBuf>,
    ) -> Self {
        Self {
            api,
            repositories,
            state,
            configured_executable,
            busy: AtomicBool::new(false),
        }
    }

    pub fn start(self: &Arc<Self>, id: Uuid) {
        if self.busy.swap(true, Ordering::AcqRel) {
            return;
        }
        let worker = Arc::clone(self);
        tokio::spawn(async move {
            if let Err(message) = worker.run(id).await {
                tracing::warn!(operation_id = %id, %message, "Emulator package work did not finish");
            }
            worker.busy.store(false, Ordering::Release);
        });
    }

    fn source(&self, workflow: &Workflow) -> Result<(PathBuf, String), Failure> {
        let unavailable = || Failure {
            code: "source_unavailable",
            message: "Choose an absolute local Windows drive path".into(),
        };
        let input = workflow.source.as_deref().ok_or_else(unavailable)?;
        let path = if input == "@configured" {
            self.configured_executable
                .as_deref()
                .and_then(Path::parent)
                .ok_or_else(unavailable)?
        } else {
            Path::new(input)
        };
        let mut components = path.components();
        if !matches!(components.next(), Some(Component::Prefix(prefix)) if matches!(prefix.kind(), Prefix::Disk(_)))
            || components.next() != Some(Component::RootDir)
            || path
                .as_os_str()
                .to_string_lossy()
                .split('\\')
                .any(|part| matches!(part, "." | ".."))
            || components.any(|part| !matches!(part, Component::Normal(_)))
        {
            return Err(unavailable());
        }
        Ok((
            path.to_owned(),
            path.to_str().ok_or_else(unavailable)?.to_owned(),
        ))
    }

    async fn run(&self, id: Uuid) -> Result<(), String> {
        let operation = self.api.get(id).await?;
        let Some(workflow) = &operation.workflow else {
            return Ok(());
        };
        if !matches!(operation.state, State::Pending | State::Prepared)
            || matches!(workflow.phase.as_str(), "review" | "failed")
        {
            return Ok(());
        }
        if let Err(failure) = self.do_work(&operation, workflow).await {
            // Source names and upstream diagnostics are deliberately not echoed into application logs.
            self.api
                .report(
                    id,
                    workflow.run_id,
                    json!({ "type": "failure", "code": failure.code }),
                )
                .await?;
            tracing::warn!(operation_id = %id, code = failure.code, "Emulator package operation stopped");
            let _ = failure.message; // Detailed filesystem diagnostics remain available through the local CLI.
        }
        Ok(())
    }

    async fn do_work(&self, op: &Operation, workflow: &Workflow) -> Result<(), Failure> {
        let err = |code, message| Failure { code, message };
        if workflow.phase == "inspecting" {
            let (path, label) = self.source(workflow)?;
            let preview = tokio::task::spawn_blocking(move || package::preview(&path, None, &[]))
                .await
                .map_err(|error| err("source_unavailable", error.to_string()))?
                .map_err(fail("source_unavailable"))?;
            let dlls: Vec<_> = preview
                .manifest
                .files
                .iter()
                .filter(|file| {
                    !file.path.contains('/') && file.path.to_ascii_lowercase().ends_with(".dll")
                })
                .map(|file| &file.path)
                .collect();
            return self.api.report(op.id, workflow.run_id, json!({
                "type": "review", "review": {
                    "packageId": preview.package_id, "emulatorVersion": preview.manifest.emulator_version,
                    "fileCount": preview.manifest.files.len(), "excludedCount": preview.excluded.len(),
                    "expandedSizeBytes": preview.expanded_size_bytes, "sourcePath": label,
                    "dlls": dlls.iter().take(32).collect::<Vec<_>>(), "dllCount": dlls.len(),
                }
            })).await.map_err(|message| err("commit_unconfirmed", message));
        }

        if workflow.source.is_some() {
            let (source, _) = self.source(workflow)?;
            package::require_separate_staging(&source, &self.state)
                .map_err(fail("source_unavailable"))?;
        }
        let (_lock, staged) =
            package::operation_staging(&self.state, op.id).map_err(fail("local_archive_failed"))?;
        let repository = self
            .repositories
            .open(op.repository_id)
            .map_err(|error| err("repository_failed", error.to_string()))?;
        let configuration = self.repositories.summary(op.repository_id);
        let auto = self.repositories.transport_mode(op.repository_id) == Some(TransportMode::Auto);
        let (progress_tx, mut progress_rx) = watch::channel(Value::Null);
        let progress: Progress = Arc::new(move |phase, transport, count| {
            let mut value = json!({ "phase": phase });
            if let Some(transport) = transport {
                value["transport"] = json!(transport);
                value["fallback"] = json!(auto && transport == "relay");
            }
            if let Some((bytes, total)) = count {
                value["bytes"] = json!(bytes);
                value["total"] = json!(total);
            }
            progress_tx.send_replace(value);
        });
        let transfer = async {
            let mut local = None;
            if op.kind == Kind::Import {
                match std::fs::symlink_metadata(&staged) {
                    Ok(_) => {
                        let archive = staged.clone();
                        let (metadata, _) =
                            tokio::task::spawn_blocking(move || package::inspect(&archive))
                                .await
                                .map_err(|error| err("local_archive_failed", error.to_string()))?
                                .map_err(fail("local_archive_failed"))?;
                        if op
                            .package
                            .as_ref()
                            .is_some_and(|reserved| reserved != &metadata)
                        {
                            return Err(err(
                                "local_archive_failed",
                                "Staged archive differs from the reserved archive".into(),
                            ));
                        }
                        if op.state == State::Prepared {
                            local = Some(metadata);
                        } else {
                            // Unclaimed staging can be left by the former CLI. Recheck the confirmed source below.
                            package::remove_staged_package(&staged)
                                .map_err(fail("local_archive_failed"))?;
                        }
                    }
                    Err(error) if error.kind() == ErrorKind::NotFound => (),
                    Err(error) => return Err(err("local_archive_failed", error.to_string())),
                }
                if local.is_none()
                    && let Some(review) = &workflow.review
                {
                    let (source, _) = self.source(workflow)?;
                    let approved = review.package_id.clone();
                    let archive = staged.clone();
                    let progress = Arc::clone(&progress);
                    local = Some(
                        tokio::task::spawn_blocking(move || {
                            progress("building", None, None);
                            let inventory = package::preview(&source, None, &[])
                                .map_err(fail("source_unavailable"))?;
                            if inventory.package_id != approved {
                                return Err(Failure {
                                    code: "source_changed",
                                    message: "Preview changed".into(),
                                });
                            }
                            package::build_with_validation_notice(
                                &source,
                                &inventory,
                                &archive,
                                &[],
                                || progress("validating", None, None),
                            )
                            .map_err(fail("local_archive_failed"))
                        })
                        .await
                        .map_err(|error| err("local_archive_failed", error.to_string()))??,
                    );
                }
            }
            let cancel = CancelFlag::new();
            let result = self
                .api
                .execute_reporting(
                    op,
                    repository.as_ref(),
                    configuration,
                    local.as_ref().map(|metadata| (staged.as_path(), metadata)),
                    &cancel,
                    &progress,
                )
                .await;
            if let Err(message) = result {
                if matches!(self.api.get(op.id).await, Ok(state) if state.state == State::Cancelled)
                {
                    if let Err(error) = package::remove_staged_package(&staged) {
                        tracing::warn!(%error, operation_id = %op.id, "Cancelled package staging cleanup failed");
                    }
                    return Ok(());
                }
                let code = if message.contains("reserved local ZIP is missing") {
                    "local_archive_required"
                } else {
                    "repository_failed"
                };
                return Err(err(code, message));
            }
            if let Err(error) = package::remove_staged_package(&staged) {
                tracing::warn!(%error, operation_id = %op.id, "Committed package staging cleanup failed");
            }
            Ok(())
        };
        tokio::pin!(transfer);
        let mut timer = tokio::time::interval(Duration::from_secs(1));
        timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let report_progress = async {
            let mut last = None;
            loop {
                timer.tick().await;
                let update = progress_rx.borrow_and_update().clone();
                if !update.is_null()
                    && last.as_ref() != Some(&update)
                    && self
                        .api
                        .report(
                            op.id,
                            workflow.run_id,
                            json!({"type": "progress", "progress": update}),
                        )
                        .await
                        .is_ok()
                {
                    last = Some(update);
                }
            }
        };
        tokio::select! {
            result = &mut transfer => result,
            () = report_progress => unreachable!("progress polling runs until the transfer finishes"),
        }
    }
}

use std::process::ExitCode;
use std::sync::Arc;
use std::time::Duration;

use clap::Parser;
use emucat_agent::archive_cache::ArchiveCache;
use emucat_agent::cli::{Cli, Command, Overrides, print_info};
use emucat_agent::config::{Config, ConfigError, Severity, TransportMode, process_env, validate};
use emucat_agent::connectivity::{self, ConnectionEnd, ConnectionSettings, check_transport};
use emucat_agent::credentials::{self, CredentialStore, Secret};
use emucat_agent::discovery::{self, ScanLimits};
use emucat_agent::media::MediaScanLimits;
use emucat_agent::media_queue::MediaQueue;
use emucat_agent::media_sync::{HttpMediaApi, MediaSync, MediaSyncConfig};
use emucat_agent::pairing::{self, PairingRequest};
use emucat_agent::platform::{Architecture, Platform};
use emucat_agent::protocol::AgentHello;
use emucat_agent::registration::{AgentOperations, OperationsConfig, RepositoryProvider};
use emucat_agent::relay::RelayEndpoint;
use emucat_agent::repository::CancelFlag;
use emucat_agent::sftp::ConfiguredRepositories;
use emucat_agent::virtualbox::VirtualBoxLimits;
use emucat_agent::{logging, platform, protocol, shutdown};
use uuid::Uuid;

fn main() -> ExitCode {
    let mut args = std::env::args_os().skip(1);
    if args.next().is_some_and(|arg| arg == "__watch-managed-job") {
        let state = args.next().map(std::path::PathBuf::from);
        let job = args
            .next()
            .and_then(|arg| arg.into_string().ok())
            .and_then(|id| Uuid::parse_str(&id).ok());
        let session = args
            .next()
            .and_then(|arg| arg.into_string().ok())
            .and_then(|id| Uuid::parse_str(&id).ok());
        return match (state, job, session, args.next()) {
            (Some(state), Some(job), Some(session), None)
                if emucat_agent::process::watch_managed_job(&state, job, session).is_ok() =>
            {
                ExitCode::SUCCESS
            }
            _ => ExitCode::FAILURE,
        };
    }
    let cli = Cli::parse();
    if let Some(Command::ImportOva {
        file,
        name,
        description,
        dry_run,
        json,
    }) = cli.command.as_ref()
    {
        return ExitCode::from(import_ova(
            &cli,
            file,
            name,
            description.as_deref(),
            *dry_run,
            *json,
        ));
    }
    let result = match cli.command.as_ref().unwrap_or(&Command::Run) {
        Command::ImportOva { .. } => unreachable!("handled above"),
        Command::Info => {
            print_info();
            Ok(())
        }
        Command::CheckConfig => check_config(&cli),
        Command::LaunchCheck { emulator, vm } => launch_check(&cli, emulator, vm),
        Command::Run => run(&cli),
        Command::Pair { name, force } => pair(&cli, name.as_deref(), *force),
        Command::Unpair => unpair(&cli),
        Command::Discover => discover(&cli),
        Command::MediaStatus => media_status(&cli),
        Command::CacheStatus => cache_status(&cli),
        Command::RepositoryCheck { repository } => repository_check(&cli, *repository),
        Command::RepositoryPassphrase { repository } => repository_passphrase(&cli, *repository),
        Command::EmulatorPackage { command } => emulator_package_command(&cli, command),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("error: {message}");
            ExitCode::FAILURE
        }
    }
}

fn emulator_package_command(
    cli: &Cli,
    command: &emucat_agent::cli::PackageCommand,
) -> Result<(), String> {
    use emucat_agent::cli::PackageCommand;
    use emucat_agent::emulator_package as package;
    use emucat_agent::package_operation::{Kind, PackageApi, State};
    use std::io::ErrorKind;

    fn print_json(data: impl serde::Serialize) -> Result<(), String> {
        println!(
            "{}",
            serde_json::to_string_pretty(&data).map_err(|error| error.to_string())?
        );
        Ok(())
    }

    let (id, build_request) = match command {
        PackageCommand::InspectSource { source } => {
            return print_json(
                package::preview(
                    &source.directory,
                    source.version.as_deref(),
                    &source.exclusions,
                )
                .map_err(|error| error.to_string())?,
            );
        }
        PackageCommand::InspectArchive { file } => {
            let (metadata, manifest) = package::inspect(file).map_err(|error| error.to_string())?;
            return print_json(serde_json::json!({ "package": metadata, "manifest": manifest }));
        }
        PackageCommand::Build {
            source,
            confirm_package,
            output,
        } => {
            let inventory = package_review(source, confirm_package)?;
            return print_json(
                package::build(&source.directory, &inventory, output, &source.exclusions)
                    .map_err(|error| error.to_string())?,
            );
        }
        PackageCommand::Register {
            source,
            confirm_package,
            operation,
        } => (*operation, Some((source, confirm_package))),
        PackageCommand::Operate { operation } => (*operation, None),
    };
    if !cfg!(all(windows, target_arch = "x86_64")) {
        return Err("Package repository operations require a Windows x64 Agent".into());
    }
    let config = load(cli).map_err(|error| error.to_string())?;
    check_transport(&config.api_url).map_err(|error| error.to_string())?;
    let stored = credential_store(&config)?
        .load()
        .map_err(|error| error.to_string())?
        .ok_or("This Agent is not paired")?;
    if !stored.belongs_to(&config.api_url) {
        return Err("The paired credential belongs to a different server".into());
    }
    let state_dir = config
        .state_dir
        .as_ref()
        .ok_or("Missing Agent state directory")?;
    if let Some((source, _)) = build_request {
        package::require_separate_staging(&source.directory, state_dir)
            .map_err(|error| error.to_string())?;
    }
    let (_lock, staged) =
        package::operation_staging(state_dir, id).map_err(|error| error.to_string())?;
    let api = PackageApi::new(config.api_url.clone(), &stored.credential, stored.agent_id)?;
    logging::init(&config.log_level, config.log_format).map_err(|error| error.to_string())?;
    let repositories = ConfiguredRepositories::new(config.repositories, state_dir.clone())
        .with_transport(config.transport)
        .with_relay(RelayEndpoint::new(
            &config.api_url,
            stored.credential.clone(),
        ));
    runtime()?.block_on(async {
        let plan = api.get(id).await?;
        if plan.state == State::Cancelled {
            package::remove_staged_package(&staged).map_err(|error| error.to_string())?;
            return Err("This package operation was cancelled".into());
        }
        if plan.state == State::Succeeded {
            package::remove_staged_package(&staged).map_err(|error| error.to_string())?;
            return print_json(plan);
        }
        let repository = repositories
            .open(plan.repository_id)
            .map_err(|error| error.to_string())?;
        let configuration = repositories.summary(plan.repository_id);
        let mut archive = None;
        if plan.kind == Kind::Import {
            if let Some((source, confirmed)) = build_request {
                let approved = package_review(source, confirmed)?;
                match std::fs::symlink_metadata(&staged) {
                    Ok(_) => {
                        let (metadata, _) =
                            package::inspect(&staged).map_err(|error| error.to_string())?;
                        if metadata.package_id != approved.package_id {
                            return Err("The staged ZIP differs from the reviewed content".into());
                        }
                        archive = Some(metadata);
                    }
                    Err(error) if error.kind() == ErrorKind::NotFound => {
                        eprintln!("Building and validating the reviewed package...");
                        archive = Some(
                            package::build(
                                &source.directory,
                                &approved,
                                &staged,
                                &source.exclusions,
                            )
                            .map_err(|error| error.to_string())?,
                        );
                    }
                    Err(error) => return Err(error.to_string()),
                }
            } else {
                if plan.state == State::Pending {
                    return Err(
                        "Run register with the source directory and confirmed manifest ID first"
                            .into(),
                    );
                }
                match std::fs::symlink_metadata(&staged) {
                    Ok(_) => {
                        archive = Some(
                            package::inspect(&staged)
                                .map_err(|error| error.to_string())?
                                .0,
                        )
                    }
                    Err(error) if error.kind() == ErrorKind::NotFound => (),
                    Err(error) => return Err(error.to_string()),
                }
            }
        } else if build_request.is_some() {
            return Err("This operation is not an import; use operate".into());
        }
        let cancel = CancelFlag::new();
        let signal = cancel.clone();
        let handler = tokio::spawn(async move {
            if tokio::signal::ctrl_c().await.is_ok() {
                signal.cancel();
            }
        });
        let result = api
            .execute(
                &plan,
                repository.as_ref(),
                configuration,
                archive
                    .as_ref()
                    .map(|metadata| (staged.as_path(), metadata)),
                &cancel,
            )
            .await;
        handler.abort();
        let result = result?;
        package::remove_staged_package(&staged).map_err(|error| {
            format!("Operation committed; local staging cleanup failed: {error}")
        })?;
        print_json(result)
    })
}

fn package_review(
    source: &emucat_agent::cli::PackageSource,
    confirmed: &str,
) -> Result<emucat_agent::emulator_package::Preview, String> {
    let reviewed = emucat_agent::emulator_package::preview(
        &source.directory,
        source.version.as_deref(),
        &source.exclusions,
    )
    .map_err(|error| error.to_string())?;
    if reviewed.package_id != confirmed {
        return Err(
            "Source does not match the confirmed manifest. Run inspect-source and review it again"
                .into(),
        );
    }
    Ok(reviewed)
}

fn load(cli: &Cli) -> Result<Config, ConfigError> {
    let overrides = Overrides::from(cli);
    Config::load(
        overrides.config_path.as_deref(),
        &process_env,
        &overrides.settings,
    )
}

/// Prints every problem found, and fails if any of them is an error.
fn report_validation(config: &Config) -> Result<(), String> {
    let issues = validate(config);
    for issue in &issues {
        eprintln!("{issue}");
    }
    let errors = issues
        .iter()
        .filter(|issue| issue.severity == Severity::Error)
        .count();
    if errors > 0 {
        return Err(format!("configuration has {errors} error(s)"));
    }
    Ok(())
}

fn check_config(cli: &Cli) -> Result<(), String> {
    let config = load(cli).map_err(|error| error.to_string())?;
    report_validation(&config)?;
    println!("Configuration is valid.");
    Ok(())
}

fn runtime() -> Result<tokio::runtime::Runtime, String> {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|error| format!("cannot start the runtime: {error}"))
}

fn credential_store(config: &Config) -> Result<Box<dyn CredentialStore>, String> {
    let state_dir = config
        .state_dir
        .as_deref()
        .ok_or("no state directory is configured and no default is known")?;
    Ok(credentials::platform_store(state_dir))
}

fn identity() -> Result<(Platform, Architecture), String> {
    let info = platform::PlatformInfo::current();
    let platform = info
        .platform()
        .ok_or_else(|| format!("unsupported operating system: {}", info.os))?;
    let architecture = info
        .architecture()
        .ok_or_else(|| format!("unsupported architecture: {}", info.arch))?;
    Ok((platform, architecture))
}

/// Resolves when the operating system asks the agent to stop.
async fn stop_requested() {
    match shutdown::wait_for_signal().await {
        Ok(signal) => tracing::info!(signal, "Stop requested"),
        Err(error) => tracing::error!(%error, "Cannot listen for shutdown signals; stopping"),
    }
}

fn run(cli: &Cli) -> Result<(), String> {
    let config = load(cli).map_err(|error| error.to_string())?;
    logging::init(&config.log_level, config.log_format).map_err(|error| error.to_string())?;
    report_validation(&config)?;
    check_transport(&config.api_url).map_err(|error| error.to_string())?;

    let stored = credential_store(&config)?
        .load()
        .map_err(|error| error.to_string())?
        .ok_or("this agent is not paired. Run `emucat-agent pair` first")?;
    if !stored.belongs_to(&config.api_url) {
        return Err(format!(
            "the stored credential belongs to {}, not to {}. It is not sent to another server. \
             Run `emucat-agent pair --force` to pair with this one",
            stored.server_origin, config.api_url
        ));
    }

    let (host, architecture) = identity()?;
    let info = platform::PlatformInfo::current();
    tracing::info!(
        version = env!("CARGO_PKG_VERSION"),
        protocol = protocol::PROTOCOL_VERSION,
        os = info.os,
        arch = info.arch,
        api_url = %config.api_url,
        agent_id = %stored.agent_id,
        emulators = config.emulators.len(),
        virtualbox = config.virtualbox.is_some(),
        "Agent started"
    );

    let media_api = HttpMediaApi::new(&config.api_url, stored.credential.clone())?;
    // VirtualBox screenshots go through the same media endpoint, by their own path (decision 0046).
    let capture_api = Arc::new(HttpMediaApi::new(
        &config.api_url,
        stored.credential.clone(),
    )?);
    // The relay (decision 0055) is the paired server's, with the same credential.
    let relay = RelayEndpoint::new(&config.api_url, stored.credential.clone());
    let mut settings = ConnectionSettings::new(
        &config.api_url,
        stored.credential,
        AgentHello {
            agent_version: env!("CARGO_PKG_VERSION").to_owned(),
            platform: host,
            architecture,
            emulator_packages: cfg!(all(windows, target_arch = "x86_64")),
            box86_mode: config
                .emulators
                .get(&emucat_agent::emulators::EmulatorType::Box86)
                .map(|config| {
                    if config.managed_86box(emucat_agent::emulators::EmulatorType::Box86) {
                        emucat_agent::config::Box86Mode::Managed
                    } else {
                        emucat_agent::config::Box86Mode::External
                    }
                }),
        },
        host,
        config.emulators.clone(),
    );
    settings.virtualbox = config.virtualbox.clone().map(Arc::new);
    let agent_id = stored.agent_id;
    if settings.hello.emulator_packages {
        let state = config
            .state_dir
            .clone()
            .ok_or("Missing Agent state directory")?;
        settings.packages = Some(Arc::new(
            emucat_agent::package_workflow::PackageWorker::new(
                emucat_agent::package_operation::PackageApi::new(
                    config.api_url.clone(),
                    &settings.credential,
                    agent_id,
                )?,
                ConfiguredRepositories::new(config.repositories.clone(), state.clone())
                    .with_transport(config.transport)
                    .with_relay(relay.clone()),
                state,
                config
                    .emulators
                    .get(&emucat_agent::emulators::EmulatorType::Box86)
                    .filter(|config| {
                        !config.managed_86box(emucat_agent::emulators::EmulatorType::Box86)
                    })
                    .map(|config| config.executable.clone()),
            ),
        ));
    }
    let runtime = runtime()?;
    let end = runtime.block_on(async {
        let media = MediaSync::new(MediaSyncConfig {
            agent_id,
            state_dir: config
                .state_dir
                .clone()
                .ok_or("no state directory is configured and no default is known")?,
            emulators: Arc::clone(&settings.emulators),
            settings: config.media.clone(),
            api: Arc::new(media_api),
            scan_limits: MediaScanLimits::default(),
        })?;
        settings.media = Some(Arc::clone(&media));
        // Loading resumes interrupted work, which needs the runtime.
        let operations = operations(&config, agent_id, &settings, Arc::clone(&media), relay)?;
        operations.set_capture_uploader(capture_api);
        settings.operations = Some(operations);
        let watcher = tokio::spawn(Arc::clone(&media).run());
        let end = connectivity::run(settings, stop_requested()).await;
        media.shutdown();
        let _ = watcher.await;
        Ok::<_, String>(end)
    })?;
    // Blocking work has been told to stop, and notices within one read.
    runtime.shutdown_timeout(Duration::from_secs(10));
    tracing::info!(reason = %end, "Agent stopped");
    match end {
        ConnectionEnd::Shutdown => Ok(()),
        other => Err(other.to_string()),
    }
}

fn operations(
    config: &Config,
    agent_id: Uuid,
    settings: &ConnectionSettings,
    media: Arc<MediaSync>,
    relay: RelayEndpoint,
) -> Result<Arc<AgentOperations>, String> {
    let state_dir = config
        .state_dir
        .clone()
        .ok_or("no state directory is configured and no default is known")?;
    let staging_dir = config
        .effective_staging_dir()
        .ok_or("no staging directory is configured and no default is known")?;
    let restore = config
        .restore_settings()
        .ok_or("no state directory is configured and no default is known")?;
    AgentOperations::load(OperationsConfig {
        agent_id,
        restore,
        repositories: Arc::new(
            ConfiguredRepositories::new(config.repositories.clone(), state_dir.clone())
                .with_transport(config.transport)
                .with_relay(relay),
        ),
        state_dir,
        staging_dir,
        emulators: Arc::clone(&settings.emulators),
        retry_delay: Duration::from_secs(5),
        media: Some(media),
        execution: config.execution,
        virtualbox: config
            .virtualbox
            .clone()
            .map(emucat_agent::virtualbox::VirtualBoxSettings::new),
    })
}

/// What the queue holds, without connecting to anything. Which server has what is the server's to say.
fn media_status(cli: &Cli) -> Result<(), String> {
    let config = load(cli).map_err(|error| error.to_string())?;
    let state_dir = config
        .state_dir
        .clone()
        .ok_or("no state directory is configured and no default is known")?;
    let stored = credential_store(&config)?
        .load()
        .map_err(|error| error.to_string())?
        .ok_or("this agent is not paired, so it has no screenshot queue")?;
    let queue = MediaQueue::load(&state_dir, stored.agent_id).map_err(|error| error.to_string())?;
    let status = queue.status(std::iter::empty());
    let json = serde_json::to_string_pretty(&status).map_err(|error| error.to_string())?;
    println!("{json}");
    Ok(())
}

/// What the cache holds, without connecting to anything. Opening it also tidies what a crash left behind.
fn cache_status(cli: &Cli) -> Result<(), String> {
    let config = load(cli).map_err(|error| error.to_string())?;
    let directory = config
        .effective_cache_dir()
        .ok_or("no cache directory is configured and no default is known")?;
    let cache = ArchiveCache::open(directory, config.cache_max_bytes);
    let usage = cache.usage();
    println!("Cache directory: {}", cache.directory().display());
    println!("Limit: {} bytes", cache.max_bytes());
    println!("Archives: {}", usage.entries);
    println!("In use: {} bytes", usage.total_bytes);
    Ok(())
}

fn repository_check(cli: &Cli, repository_id: Uuid) -> Result<(), String> {
    let config = load(cli).map_err(|error| error.to_string())?;
    let state_dir = config
        .state_dir
        .clone()
        .ok_or("no state directory is configured and no default is known")?;
    if !config.repositories.contains_key(&repository_id) {
        return Err(format!(
            "this agent has no configuration for repository {repository_id}"
        ));
    }
    logging::init(&config.log_level, config.log_format).map_err(|error| error.to_string())?;
    let mut repositories = ConfiguredRepositories::new(config.repositories.clone(), state_dir)
        .with_transport(config.transport);
    // The relay needs this agent's credential, and only for the server it belongs to.
    let stored = credential_store(&config)
        .ok()
        .and_then(|store| store.load().ok().flatten())
        .filter(|stored| stored.belongs_to(&config.api_url));
    if let Some(stored) = stored {
        repositories =
            repositories.with_relay(RelayEndpoint::new(&config.api_url, stored.credential));
    } else if repositories.transport_mode(repository_id) == Some(TransportMode::Relay) {
        return Err(
            "this repository uses the server relay, and this agent is not paired with the configured \
             server. Run `emucat-agent pair` first"
                .to_owned(),
        );
    }
    let repository = repositories
        .open(repository_id)
        .map_err(|error| error.message)?;
    match repositories.summary(repository_id) {
        Some(summary) => println!(
            "Testing {}@{}:{} with remote root {} (transport: {:?})",
            summary.username,
            summary.host,
            summary.port,
            summary.remote_root,
            repositories
                .transport_mode(repository_id)
                .expect("configured repository")
        ),
        None => println!("Testing through the server relay at {}", config.api_url),
    }
    let report = runtime()?
        .block_on(repository.health_check(&CancelFlag::new()))
        .map_err(|error| format!("{}: {}", error.kind.code(), error.message))?;
    println!("Transport used: {}", repository.transport().as_str());
    println!("Connection and authentication: ok");
    println!(
        "Host key: trusted ({})",
        report.host_key_fingerprint.as_deref().unwrap_or("unknown")
    );
    println!("Remote root readable: {}", report.root_readable);
    println!("Remote root writable: {}", report.root_writable);
    println!(
        "Publication that cannot overwrite: {}",
        report.no_overwrite_publication
    );
    match report.free_bytes {
        Some(free) => println!("Free space: {free} bytes"),
        None => println!("Free space: not reported by this server"),
    }
    Ok(())
}

fn repository_passphrase(cli: &Cli, repository_id: Uuid) -> Result<(), String> {
    let config = load(cli).map_err(|error| error.to_string())?;
    let state_dir = config
        .state_dir
        .clone()
        .ok_or("no state directory is configured and no default is known")?;
    if !config.repositories.contains_key(&repository_id) {
        return Err(format!(
            "this agent has no configuration for repository {repository_id}"
        ));
    }
    eprintln!("Enter the passphrase. It is not shown, and is stored protected with DPAPI:");
    let passphrase = shutdown::read_secret_line().map_err(|error| error.to_string())?;
    if passphrase.is_empty() {
        return Err("the passphrase is empty, so nothing was stored".to_owned());
    }
    credentials::save_repository_passphrase(&state_dir, repository_id, &Secret::new(passphrase))
        .map_err(|error| error.to_string())?;
    println!("Stored the passphrase for repository {repository_id}.");
    Ok(())
}

fn pair(cli: &Cli, name: Option<&str>, force: bool) -> Result<(), String> {
    let config = load(cli).map_err(|error| error.to_string())?;
    logging::init(&config.log_level, config.log_format).map_err(|error| error.to_string())?;
    check_transport(&config.api_url).map_err(|error| error.to_string())?;
    let store = credential_store(&config)?;

    if !force {
        // Re-pairing replaces this agent's identity, so it has to be asked for.
        match store.load() {
            Ok(None) => {}
            Ok(Some(existing)) => {
                return Err(format!(
                    "this agent is already paired with {} as {}. Use `pair --force` to replace it",
                    existing.server_origin, existing.agent_id
                ));
            }
            Err(error) => return Err(format!("{error}. `pair --force` replaces it")),
        }
    }

    let (platform, architecture) = identity()?;
    let name = name
        .and_then(pairing::sanitize_agent_name)
        .or_else(|| config.agent_name.clone())
        .unwrap_or_else(|| pairing::default_agent_name(&process_env));
    let request = PairingRequest {
        name: name.clone(),
        platform,
        architecture,
        agent_version: env!("CARGO_PKG_VERSION").to_owned(),
        protocol_version: protocol::PROTOCOL_VERSION,
    };

    let stored = runtime()?
        .block_on(pairing::pair(
            &config.api_url,
            &request,
            store.as_ref(),
            |code, expires_at| {
                println!("Pairing with {} as \"{name}\".", config.api_url);
                println!();
                println!("    Pairing code: {code}");
                println!();
                println!("Enter this code on the Agents page of the EmuCat web app.");
                println!("It expires at {expires_at}. Waiting for approval...");
            },
            stop_requested(),
        ))
        .map_err(|error| error.to_string())?;
    println!(
        "Paired as agent {}. Start it with `emucat-agent run`.",
        stored.agent_id
    );
    Ok(())
}

fn unpair(cli: &Cli) -> Result<(), String> {
    let config = load(cli).map_err(|error| error.to_string())?;
    credential_store(&config)?
        .delete()
        .map_err(|error| error.to_string())?;
    println!(
        "Removed the local credential. The server still lists this agent: revoke it in the web app."
    );
    Ok(())
}

fn discover(cli: &Cli) -> Result<(), String> {
    let config = load(cli).map_err(|error| error.to_string())?;
    let (host, _) = identity()?;
    let report = discovery::scan_all(
        &config.emulators,
        config.virtualbox.as_ref(),
        host,
        &ScanLimits::default(),
        &VirtualBoxLimits::default(),
    );
    let json = serde_json::to_string_pretty(&report).map_err(|error| error.to_string())?;
    println!("{json}");
    Ok(())
}

/// `import-ova` (decision 0049): an existing OVA becomes the master of a new VirtualBox catalog VM. Returns the exit
/// code, which says what kind of problem there was.
fn import_ova(
    cli: &Cli,
    file: &std::path::Path,
    name: &str,
    description: Option<&str>,
    dry_run: bool,
    json: bool,
) -> u8 {
    use emucat_agent::emulators::VmName;
    use emucat_agent::import_cli::{Terminal, check_description};
    use emucat_agent::ova_import::{
        self, HttpImportApi, ImportError, ImportErrorKind as Kind, ImportRequest, ImportSettings,
    };

    let terminal = Terminal::new(json);
    let fail = |kind: Kind, code: &str, message: String| {
        terminal.finish(&Err(ImportError::new(kind, code, message)))
    };

    // The arguments and the file first: they need no configuration, no credential and no server.
    let vm_name = match VmName::new(name) {
        Ok(vm_name) => vm_name,
        Err(error) => {
            return fail(
                Kind::InvalidInput,
                "invalid_vm_name",
                format!("Invalid catalog VM name: {error}"),
            );
        }
    };
    let description = match check_description(description) {
        Ok(description) => description,
        Err(error) => return terminal.finish(&Err(error)),
    };
    let path = match std::path::absolute(file) {
        Ok(path) => path,
        Err(error) => {
            return fail(
                Kind::InvalidInput,
                "invalid_path",
                format!("Invalid path: {error}"),
            );
        }
    };
    let inspection = match emucat_agent::ova::inspect(&path) {
        Ok(inspection) => inspection,
        Err(error) => return terminal.finish(&Err(error.into())),
    };

    let config = match load(cli) {
        Ok(config) => config,
        Err(error) => {
            return fail(
                Kind::Configuration,
                "invalid_configuration",
                error.to_string(),
            );
        }
    };
    // Logs only what is wrong: the progress is the terminal's. `--log-level` shows more.
    let level = cli.log_level.clone().unwrap_or_else(|| "warn".to_owned());
    if let Err(error) = logging::init(&level, config.log_format) {
        return fail(
            Kind::Configuration,
            "invalid_configuration",
            error.to_string(),
        );
    }
    if validate(&config)
        .iter()
        .any(|issue| issue.severity == Severity::Error)
    {
        let _ = report_validation(&config);
        return fail(
            Kind::Configuration,
            "invalid_configuration",
            "The agent's configuration has errors. Run `emucat-agent check-config`".to_owned(),
        );
    }
    if let Err(error) = check_transport(&config.api_url) {
        return fail(
            Kind::Configuration,
            "invalid_configuration",
            error.to_string(),
        );
    }
    let state_dir = match config.state_dir.clone() {
        Some(state_dir) => state_dir,
        None => {
            return fail(
                Kind::Configuration,
                "invalid_configuration",
                "No state directory is configured and no default is known".to_owned(),
            );
        }
    };
    // The same credential `run` uses, and never sent to a server it does not belong to.
    let stored = match credential_store(&config)
        .and_then(|store| store.load().map_err(|error| error.to_string()))
    {
        Ok(Some(stored)) => stored,
        Ok(None) => {
            return fail(
                Kind::Configuration,
                "not_paired",
                "This agent is not paired. Run `emucat-agent pair` first".to_owned(),
            );
        }
        Err(error) => return fail(Kind::Configuration, "credential_unreadable", error),
    };
    if !stored.belongs_to(&config.api_url) {
        return fail(
            Kind::Configuration,
            "credential_mismatch",
            format!(
                "The stored credential belongs to {}, not to {}. It is not sent to another server",
                stored.server_origin, config.api_url
            ),
        );
    }
    let relay = RelayEndpoint::new(&config.api_url, stored.credential.clone());
    let api = match HttpImportApi::new(&config.api_url, stored.credential) {
        Ok(api) => api,
        Err(error) => return fail(Kind::Configuration, "invalid_configuration", error),
    };

    terminal.banner(&path, vm_name.as_str(), config.api_url.as_str(), dry_run);
    let settings = ImportSettings {
        state_dir: state_dir.clone(),
        server_origin: stored.server_origin.clone(),
        api: Arc::new(api),
        repositories: Arc::new(
            ConfiguredRepositories::new(config.repositories.clone(), state_dir)
                .with_transport(config.transport)
                .with_relay(relay),
        ),
        reporter: terminal.reporter(),
        retry_delay: Duration::from_secs(5),
    };
    let request = ImportRequest {
        file: path,
        vm_name,
        description,
        dry_run,
        inspection: Some(inspection),
    };
    let runtime = match runtime() {
        Ok(runtime) => runtime,
        Err(error) => return fail(Kind::Internal, "internal_error", error),
    };
    let result = runtime.block_on(async {
        let cancel = CancelFlag::new();
        // The first Ctrl+C asks for a cancellation, which still tells the server and cleans up. A second one leaves
        // at once: the journal lets the next run settle whatever was left.
        let watcher = {
            let cancel = cancel.clone();
            tokio::spawn(async move {
                if shutdown::wait_for_signal().await.is_ok() {
                    cancel.cancel();
                    eprintln!(
                        "\nCancelling... Press Ctrl+C again to leave at once; the next run settles what is left."
                    );
                    if shutdown::wait_for_signal().await.is_ok() {
                        std::process::exit(130);
                    }
                }
            })
        };
        let result = ova_import::run(&settings, request, &cancel).await;
        watcher.abort();
        result
    });
    runtime.shutdown_timeout(Duration::from_secs(5));
    terminal.finish(&result)
}

/// Everything a launch checks, and the command it would run. Starts nothing.
fn launch_check(cli: &Cli, emulator: &str, vm: &str) -> Result<(), String> {
    use emucat_agent::emulators::{EmulatorType, VmName};
    let config = load(cli).map_err(|error| error.to_string())?;
    let emulator: EmulatorType = emulator
        .parse()
        .map_err(|_| format!("unknown emulator {emulator:?}; use 86box or qemu"))?;
    let vm_name = VmName::new(vm).map_err(|error| format!("invalid VM name: {error}"))?;
    let paths = config
        .emulators
        .get(&emulator)
        .ok_or_else(|| format!("{emulator} is not configured"))?;
    let plan = emucat_agent::launcher::plan_launch(
        emulator,
        &paths.executable,
        &paths.base_path,
        &vm_name,
    )
    .map_err(|error| format!("{}: {}", error.kind.code(), error.message))?;
    println!("program: {}", plan.spawn.program.display());
    println!("working directory: {}", plan.spawn.working_dir.display());
    println!("from: {}", plan.source);
    println!("arguments:");
    for argument in &plan.spawn.args {
        println!("  {}", argument.to_string_lossy());
    }
    println!("graceful stop: {:?}", plan.graceful);
    Ok(())
}

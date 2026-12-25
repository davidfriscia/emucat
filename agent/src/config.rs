//! Agent configuration: a TOML file, overridden by the environment and then the command line.
//!
//! Validation only reads metadata. It never creates, changes or lists anything.

use std::collections::BTreeMap;
use std::fmt;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::time::Duration;

use clap::ValueEnum;
use serde::Deserialize;
use thiserror::Error;
use tracing_subscriber::EnvFilter;
use url::Url;
use uuid::Uuid;

use crate::emulators::EmulatorType;
use crate::execution::ExecutionSettings;
use crate::extraction::ExtractionLimits;
use crate::pairing::sanitize_agent_name;
use crate::restore::RestoreSettings;
use crate::virtualbox::{VirtualBoxConfig, executable_problem};

pub const CONFIG_PATH_ENV: &str = "EMUCAT_AGENT_CONFIG";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Deserialize, ValueEnum)]
#[serde(rename_all = "lowercase")]
pub enum LogFormat {
    #[default]
    Text,
    Json,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EmulatorConfig {
    pub base_path: PathBuf,
    pub executable: PathBuf,
}

/// How this agent reaches a repository. It is keyed by the repository's UUID in the server's database,
/// and is the only source of a host, a port or a path: nothing a server or a browser sends can change
/// them. It names where a private key is, and never holds one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RepositoryConfig {
    /// How the repository is reached (decision 0055). With `relay` the SFTP settings are not needed
    /// and are empty.
    pub transport: TransportMode,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub remote_root: String,
    pub private_key_path: PathBuf,
    pub host_key_fingerprints: Vec<String>,
    pub known_hosts_path: Option<PathBuf>,
    pub connect_timeout_seconds: u64,
    pub transfer_timeout_seconds: u64,
    pub connect_retries: u32,
    pub upload_attempts: u32,
}

/// How an agent reaches a repository (decision 0055).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, ValueEnum)]
#[serde(rename_all = "lowercase")]
pub enum TransportMode {
    /// Its own SFTP connection, and the server's HTTPS relay only when that cannot reach the repository.
    #[default]
    Auto,
    /// Its own SFTP connection only.
    Sftp,
    /// The server's HTTPS relay only. Nothing here connects to the repository.
    Relay,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TransportSettings {
    pub sftp_connect_timeout: Duration,
    /// Mode and the setting that supplied it. None leaves the repository mode untouched.
    pub mode: Option<(TransportMode, &'static str)>,
}

impl Default for TransportSettings {
    fn default() -> Self {
        Self {
            sftp_connect_timeout: Duration::from_secs(5),
            mode: None,
        }
    }
}

impl TransportMode {
    pub fn uses_sftp(self) -> bool {
        self != Self::Relay
    }
}

/// How screenshots are synchronized. The defaults are deliberately gentle.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MediaSettings {
    pub max_concurrent_uploads: usize,
    pub max_upload_bytes: u64,
    /// How often everything is looked at again, in case a filesystem notification was missed.
    pub reconcile_interval: Duration,
    /// The first wait after a failed upload, which then doubles.
    pub retry_initial: Duration,
    pub retry_ceiling: Duration,
    /// How long a file must look the same before it counts as finished.
    pub stability_window: Duration,
    /// How long a transfer waits for its screenshots to reach the server before keeping the local VM.
    /// Ignored since decision 0051, when screenshots stopped holding up transfers. Kept so that existing
    /// configuration files still load.
    pub transfer_wait: Duration,
}

impl Default for MediaSettings {
    fn default() -> Self {
        Self {
            max_concurrent_uploads: 2,
            max_upload_bytes: 64 * 1024 * 1024,
            reconcile_interval: Duration::from_secs(300),
            retry_initial: Duration::from_secs(5),
            retry_ceiling: Duration::from_secs(900),
            stability_window: Duration::from_secs(2),
            transfer_wait: Duration::from_secs(120),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Config {
    pub api_url: Url,
    /// The name to pair under. Defaults to the computer name.
    pub agent_name: Option<String>,
    pub emulators: BTreeMap<EmulatorType, EmulatorConfig>,
    /// VirtualBox, which is asked for its machines rather than scanned for them. Optional: without
    /// it, discovery does not run VBoxManage at all.
    pub virtualbox: Option<VirtualBoxConfig>,
    pub state_dir: Option<PathBuf>,
    /// Where archives are built. Defaults to `staging` in the state directory.
    pub staging_dir: Option<PathBuf>,
    /// Where verified master ZIPs are kept. Defaults to `archive-cache` in the state directory.
    pub cache_dir: Option<PathBuf>,
    /// How much the cache may hold. Zero turns it off.
    pub cache_max_bytes: u64,
    pub restore_limits: ExtractionLimits,
    /// How emulators are stopped, and how long a new one must run to count as started.
    pub execution: ExecutionSettings,
    pub transport: TransportSettings,
    pub repositories: BTreeMap<Uuid, RepositoryConfig>,
    pub media: MediaSettings,
    pub log_level: String,
    pub log_format: LogFormat,
}

#[derive(Debug, Default)]
pub struct SettingOverrides {
    pub log_level: Option<String>,
    pub log_format: Option<LogFormat>,
    pub transport: Option<TransportMode>,
}

#[derive(Debug, Error)]
pub enum ConfigError {
    #[error(
        "no configuration file given and no default location is known; use --config or {CONFIG_PATH_ENV}"
    )]
    NoConfigPath,
    #[error("cannot read configuration file {path}: {source}")]
    Read {
        path: PathBuf,
        source: std::io::Error,
    },
    #[error("cannot parse configuration file {path}: {source}")]
    Parse {
        path: PathBuf,
        source: Box<toml::de::Error>,
    },
    #[error("server.api_url is required")]
    MissingApiUrl,
    #[error("invalid value for {field}: {message}")]
    Invalid {
        field: &'static str,
        message: String,
    },
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct FileConfig {
    #[serde(default)]
    server: ServerSection,
    #[serde(default)]
    agent: AgentSection,
    #[serde(default)]
    emulators: EmulatorsSection,
    #[serde(default)]
    platforms: PlatformsSection,
    #[serde(default)]
    state: StateSection,
    #[serde(default)]
    logging: LoggingSection,
    #[serde(default)]
    storage: StorageSection,
    #[serde(default)]
    repositories: BTreeMap<String, RepositorySection>,
    #[serde(default)]
    media: MediaSection,
    #[serde(default)]
    execution: ExecutionSection,
    #[serde(default)]
    transport: TransportSection,
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct TransportSection {
    sftp_connect_timeout_seconds: Option<u64>,
    mode: Option<TransportMode>,
}

impl TransportSection {
    fn resolve(self, cli: Option<TransportMode>) -> Result<TransportSettings, ConfigError> {
        let defaults = TransportSettings::default();
        let seconds = self
            .sftp_connect_timeout_seconds
            .unwrap_or(defaults.sftp_connect_timeout.as_secs());
        if !(1..=120).contains(&seconds) {
            return Err(ConfigError::Invalid {
                field: "transport.sftp_connect_timeout_seconds",
                message: "must be between 1 and 120 seconds".into(),
            });
        }
        Ok(TransportSettings {
            sftp_connect_timeout: Duration::from_secs(seconds),
            mode: cli
                .map(|mode| (mode, "cli"))
                .or_else(|| self.mode.map(|mode| (mode, "agent_toml"))),
        })
    }
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct ExecutionSection {
    stop_timeout_seconds: Option<u64>,
    start_grace_seconds: Option<u64>,
    bring_to_foreground: Option<bool>,
}

fn resolve_execution(section: ExecutionSection) -> Result<ExecutionSettings, ConfigError> {
    let defaults = ExecutionSettings::default();
    let invalid = |field: &'static str, message: &str| ConfigError::Invalid {
        field,
        message: message.to_owned(),
    };
    let stop_timeout = match section.stop_timeout_seconds {
        None => defaults.stop_timeout,
        Some(seconds) if (5..=3600).contains(&seconds) => Duration::from_secs(seconds),
        Some(_) => {
            return Err(invalid(
                "execution.stop_timeout_seconds",
                "must be between 5 and 3600",
            ));
        }
    };
    let start_grace = match section.start_grace_seconds {
        None => defaults.start_grace,
        Some(seconds) if (1..=60).contains(&seconds) => Duration::from_secs(seconds),
        Some(_) => {
            return Err(invalid(
                "execution.start_grace_seconds",
                "must be between 1 and 60",
            ));
        }
    };
    Ok(ExecutionSettings {
        stop_timeout,
        start_grace,
        bring_to_foreground: section
            .bring_to_foreground
            .unwrap_or(defaults.bring_to_foreground),
    })
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct MediaSection {
    max_concurrent_uploads: Option<u32>,
    max_upload_bytes: Option<u64>,
    reconcile_interval_seconds: Option<u64>,
    retry_initial_seconds: Option<u64>,
    retry_ceiling_seconds: Option<u64>,
    stability_seconds: Option<u64>,
    transfer_wait_seconds: Option<u64>,
}

fn resolve_media(section: MediaSection) -> Result<MediaSettings, ConfigError> {
    let defaults = MediaSettings::default();
    let invalid = |message: &str| ConfigError::Invalid {
        field: "media",
        message: message.to_owned(),
    };
    let seconds =
        |value: Option<u64>, fallback: Duration| value.map_or(fallback, Duration::from_secs);
    let settings = MediaSettings {
        max_concurrent_uploads: section
            .max_concurrent_uploads
            .map_or(defaults.max_concurrent_uploads, |value| value as usize),
        max_upload_bytes: section
            .max_upload_bytes
            .unwrap_or(defaults.max_upload_bytes),
        reconcile_interval: seconds(
            section.reconcile_interval_seconds,
            defaults.reconcile_interval,
        ),
        retry_initial: seconds(section.retry_initial_seconds, defaults.retry_initial),
        retry_ceiling: seconds(section.retry_ceiling_seconds, defaults.retry_ceiling),
        stability_window: seconds(section.stability_seconds, defaults.stability_window),
        transfer_wait: seconds(section.transfer_wait_seconds, defaults.transfer_wait),
    };
    if !(1..=16).contains(&settings.max_concurrent_uploads) {
        return Err(invalid("max_concurrent_uploads must be between 1 and 16"));
    }
    if settings.max_upload_bytes == 0 {
        return Err(invalid("max_upload_bytes must be above zero"));
    }
    if settings.reconcile_interval < Duration::from_secs(1) {
        return Err(invalid("reconcile_interval_seconds must be at least 1"));
    }
    if settings.retry_initial.is_zero() || settings.retry_ceiling < settings.retry_initial {
        return Err(invalid(
            "retry_initial_seconds must be above zero, and no more than retry_ceiling_seconds",
        ));
    }
    Ok(settings)
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct StorageSection {
    staging_dir: Option<PathBuf>,
    cache_dir: Option<PathBuf>,
    cache_max_bytes: Option<u64>,
    restore_max_files: Option<u64>,
    restore_max_expanded_bytes: Option<u64>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct RepositorySection {
    #[serde(default = "default_repository_kind")]
    kind: String,
    #[serde(default)]
    transport: TransportMode,
    #[serde(default)]
    host: String,
    #[serde(default = "default_ssh_port")]
    port: u16,
    #[serde(default)]
    username: String,
    #[serde(default)]
    remote_root: String,
    private_key_path: Option<PathBuf>,
    #[serde(default)]
    host_key_fingerprints: Vec<String>,
    known_hosts_path: Option<PathBuf>,
    #[serde(default = "default_connect_timeout")]
    connect_timeout_seconds: u64,
    #[serde(default = "default_transfer_timeout")]
    transfer_timeout_seconds: u64,
    #[serde(default = "default_connect_retries")]
    connect_retries: u32,
    #[serde(default = "default_upload_attempts")]
    upload_attempts: u32,
}

fn default_repository_kind() -> String {
    "sftp".to_owned()
}
const fn default_ssh_port() -> u16 {
    22
}
const fn default_connect_timeout() -> u64 {
    20
}
const fn default_transfer_timeout() -> u64 {
    60
}
const fn default_connect_retries() -> u32 {
    2
}
const fn default_upload_attempts() -> u32 {
    2
}

fn resolve_repositories(
    sections: BTreeMap<String, RepositorySection>,
) -> Result<BTreeMap<Uuid, RepositoryConfig>, ConfigError> {
    let invalid = |message: String| ConfigError::Invalid {
        field: "repositories",
        message,
    };
    let mut repositories = BTreeMap::new();
    for (id, section) in sections {
        let uuid =
            Uuid::parse_str(&id).map_err(|_| invalid(format!("{id} is not a repository UUID")))?;
        if section.kind != "sftp" {
            return Err(invalid(format!(
                "{id}: \"{}\" is not a supported kind. Use \"sftp\"",
                section.kind
            )));
        }
        if section.upload_attempts == 0 || section.transfer_timeout_seconds == 0 {
            return Err(invalid(format!(
                "{id}: upload_attempts and transfer_timeout_seconds must be at least 1"
            )));
        }
        if section.transport == TransportMode::Relay {
            // Nothing here connects to the repository, so nothing about the connection is accepted:
            // a half-filled SFTP section would only suggest otherwise.
            if !section.host.is_empty()
                || !section.username.is_empty()
                || !section.remote_root.is_empty()
                || section.private_key_path.is_some()
                || !section.host_key_fingerprints.is_empty()
                || section.known_hosts_path.is_some()
            {
                return Err(invalid(format!(
                    "{id}: transport = \"relay\" uses the server's own connection. Remove host, \
                     username, remote_root, private_key_path and host keys, or use \"auto\""
                )));
            }
            repositories.insert(
                uuid,
                RepositoryConfig {
                    transport: TransportMode::Relay,
                    host: String::new(),
                    port: section.port,
                    username: String::new(),
                    remote_root: String::new(),
                    private_key_path: PathBuf::new(),
                    host_key_fingerprints: Vec::new(),
                    known_hosts_path: None,
                    connect_timeout_seconds: section.connect_timeout_seconds,
                    transfer_timeout_seconds: section.transfer_timeout_seconds,
                    connect_retries: section.connect_retries,
                    upload_attempts: section.upload_attempts,
                },
            );
            continue;
        }
        if section.host.is_empty() || section.username.is_empty() {
            return Err(invalid(format!("{id}: host and username are required")));
        }
        let Some(private_key_path) = section.private_key_path else {
            return Err(invalid(format!("{id}: private_key_path is required")));
        };
        if section.remote_root.is_empty()
            || section.remote_root.contains('\\')
            || section
                .remote_root
                .split('/')
                .any(|segment| segment == "..")
        {
            return Err(invalid(format!(
                "{id}: remote_root must be a path on the server, with no \"..\""
            )));
        }
        if section.host_key_fingerprints.is_empty() && section.known_hosts_path.is_none() {
            return Err(invalid(format!(
                "{id}: host_key_fingerprints or known_hosts_path is required. Host keys are always \
                 verified"
            )));
        }
        if section
            .host_key_fingerprints
            .iter()
            .any(|fingerprint| !fingerprint.starts_with("SHA256:"))
        {
            return Err(invalid(format!(
                "{id}: host_key_fingerprints must look like SHA256:…, as ssh-keygen -lf prints them"
            )));
        }
        repositories.insert(
            uuid,
            RepositoryConfig {
                transport: section.transport,
                host: section.host,
                port: section.port,
                username: section.username,
                remote_root: section.remote_root,
                private_key_path,
                host_key_fingerprints: section.host_key_fingerprints,
                known_hosts_path: section.known_hosts_path,
                connect_timeout_seconds: section.connect_timeout_seconds,
                transfer_timeout_seconds: section.transfer_timeout_seconds,
                connect_retries: section.connect_retries,
                upload_attempts: section.upload_attempts,
            },
        );
    }
    Ok(repositories)
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct ServerSection {
    api_url: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct AgentSection {
    name: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct EmulatorsSection {
    #[serde(rename = "86box", default)]
    box86: EmulatorSection,
    #[serde(default)]
    qemu: EmulatorSection,
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct EmulatorSection {
    base_path: Option<PathBuf>,
    executable: Option<PathBuf>,
    mode: Option<Box86Mode>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Box86Mode {
    External,
    Managed,
}

impl EmulatorConfig {
    pub fn managed_86box(&self, emulator: EmulatorType) -> bool {
        emulator == EmulatorType::Box86 && self.executable.as_os_str().is_empty()
    }
}

/// Platforms that keep their own list of machines, so that no base path is involved.
#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct PlatformsSection {
    virtualbox: Option<VirtualBoxSection>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct VirtualBoxSection {
    vboxmanage: Option<PathBuf>,
}

pub const VIRTUALBOX_ENV: &str = "EMUCAT_AGENT_VIRTUALBOX_VBOXMANAGE";

/// The environment wins over the file, as for every other setting. A section without a path is an
/// error rather than a silent "not configured".
fn resolve_virtualbox(
    section: Option<VirtualBoxSection>,
    env: &dyn Fn(&str) -> Option<String>,
) -> Result<Option<VirtualBoxConfig>, ConfigError> {
    if let Some(path) = env(VIRTUALBOX_ENV) {
        return Ok(Some(VirtualBoxConfig {
            vboxmanage: PathBuf::from(path),
        }));
    }
    match section {
        None => Ok(None),
        Some(VirtualBoxSection {
            vboxmanage: Some(vboxmanage),
        }) => Ok(Some(VirtualBoxConfig { vboxmanage })),
        Some(VirtualBoxSection { vboxmanage: None }) => Err(ConfigError::Invalid {
            field: "platforms.virtualbox.vboxmanage",
            message: "is required in a [platforms.virtualbox] section".to_owned(),
        }),
    }
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct StateSection {
    dir: Option<PathBuf>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct LoggingSection {
    level: Option<String>,
    format: Option<String>,
}

/// Reads an environment variable, treating an empty value as unset.
pub fn process_env(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|value| !value.is_empty())
}

/// Default configuration file for this platform.
pub fn default_config_path(env: &dyn Fn(&str) -> Option<String>) -> Option<PathBuf> {
    if cfg!(windows) {
        env("APPDATA").map(|dir| Path::new(&dir).join("EmuCat").join("agent.toml"))
    } else if cfg!(target_os = "macos") {
        env("HOME")
            .map(|home| Path::new(&home).join("Library/Application Support/EmuCat/agent.toml"))
    } else {
        env("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .or_else(|| env("HOME").map(|home| Path::new(&home).join(".config")))
            .map(|dir| dir.join("emucat").join("agent.toml"))
    }
}

/// Default state directory for this platform.
pub fn default_state_dir(env: &dyn Fn(&str) -> Option<String>) -> Option<PathBuf> {
    if cfg!(windows) {
        env("LOCALAPPDATA").map(|dir| Path::new(&dir).join("EmuCat").join("agent"))
    } else if cfg!(target_os = "macos") {
        env("HOME").map(|home| Path::new(&home).join("Library/Application Support/EmuCat/agent"))
    } else {
        env("XDG_STATE_HOME")
            .map(PathBuf::from)
            .or_else(|| env("HOME").map(|home| Path::new(&home).join(".local/state")))
            .map(|dir| dir.join("emucat").join("agent"))
    }
}

fn parse_api_url(value: &str) -> Result<Url, ConfigError> {
    let invalid = |message: &str| ConfigError::Invalid {
        field: "server.api_url",
        message: message.to_owned(),
    };
    let url = Url::parse(value).map_err(|_| invalid("not a valid URL"))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(invalid("must use http or https"));
    }
    if !url.has_host() {
        return Err(invalid("must include a host"));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(invalid("must not contain credentials"));
    }
    if url.query().is_some() || url.fragment().is_some() {
        return Err(invalid("must not contain a query or fragment"));
    }
    Ok(url)
}

fn parse_log_format(value: &str, field: &'static str) -> Result<LogFormat, ConfigError> {
    match value {
        "text" => Ok(LogFormat::Text),
        "json" => Ok(LogFormat::Json),
        _ => Err(ConfigError::Invalid {
            field,
            message: "must be text or json".to_owned(),
        }),
    }
}

fn resolve_emulator(
    section: EmulatorSection,
    prefix: &str,
    field: &'static str,
    env: &dyn Fn(&str) -> Option<String>,
) -> Result<Option<EmulatorConfig>, ConfigError> {
    let base_path = env(&format!("{prefix}_BASE_PATH"))
        .map(PathBuf::from)
        .or(section.base_path);
    let executable = env(&format!("{prefix}_EXECUTABLE"))
        .map(PathBuf::from)
        .or(section.executable);
    let invalid = |message: &str| ConfigError::Invalid {
        field,
        message: message.to_owned(),
    };
    if section.mode.is_some() && field != "emulators.86box" {
        return Err(invalid("mode is supported only for 86Box"));
    }
    if section.mode == Some(Box86Mode::Managed) {
        if executable.is_some() {
            return Err(invalid(
                "managed 86Box must not configure an external executable",
            ));
        }
        let base_path = base_path.ok_or_else(|| invalid("managed 86Box requires base_path"))?;
        // Existing VM operations use the same base path. An empty executable is never launchable
        // through the external launcher and is recognized only for the managed 86Box entry.
        return Ok(Some(EmulatorConfig {
            base_path,
            executable: PathBuf::new(),
        }));
    }
    if executable
        .as_ref()
        .is_some_and(|path| path.as_os_str().is_empty())
    {
        return Err(invalid("external executable must not be empty"));
    }
    match (base_path, executable) {
        (None, None) => Ok(None),
        (Some(base_path), Some(executable)) => Ok(Some(EmulatorConfig {
            base_path,
            executable,
        })),
        _ => Err(ConfigError::Invalid {
            field,
            message: "base_path and executable must be set together".to_owned(),
        }),
    }
}

impl Config {
    /// Where archives are built, if that is known.
    pub fn effective_staging_dir(&self) -> Option<PathBuf> {
        self.staging_dir
            .clone()
            .or_else(|| self.state_dir.as_ref().map(|dir| dir.join("staging")))
    }

    /// Where verified master ZIPs are kept, if that is known.
    pub fn effective_cache_dir(&self) -> Option<PathBuf> {
        self.cache_dir
            .clone()
            .or_else(|| self.state_dir.as_ref().map(|dir| dir.join("archive-cache")))
    }

    /// What restores use, if the state directory is known.
    pub fn restore_settings(&self) -> Option<RestoreSettings> {
        Some(RestoreSettings {
            cache_dir: self.effective_cache_dir()?,
            cache_max_bytes: self.cache_max_bytes,
            limits: self.restore_limits,
        })
    }

    /// Loads the configuration. An explicitly chosen file must exist. The default file is
    /// optional, so that an agent can be configured through the environment alone.
    pub fn load(
        path: Option<&Path>,
        env: &dyn Fn(&str) -> Option<String>,
        overrides: &SettingOverrides,
    ) -> Result<Self, ConfigError> {
        let explicit = path
            .map(Path::to_path_buf)
            .or_else(|| env(CONFIG_PATH_ENV).map(PathBuf::from));
        let file = match &explicit {
            Some(path) => read_file(path)?,
            None => match default_config_path(env) {
                Some(path) if path.exists() => read_file(&path)?,
                _ => FileConfig::default(),
            },
        };
        Self::resolve(file, env, overrides)
    }

    /// Parses configuration text, for tests and tools. File reading is not involved.
    pub fn from_toml(
        text: &str,
        env: &dyn Fn(&str) -> Option<String>,
        overrides: &SettingOverrides,
    ) -> Result<Self, ConfigError> {
        let file = toml::from_str(text).map_err(|source| ConfigError::Parse {
            path: PathBuf::from("<text>"),
            source: Box::new(source),
        })?;
        Self::resolve(file, env, overrides)
    }

    fn resolve(
        file: FileConfig,
        env: &dyn Fn(&str) -> Option<String>,
        overrides: &SettingOverrides,
    ) -> Result<Self, ConfigError> {
        let api_url = env("EMUCAT_AGENT_API_URL")
            .or(file.server.api_url)
            .ok_or(ConfigError::MissingApiUrl)?;

        let mut emulators = BTreeMap::new();
        let sections = [
            (
                EmulatorType::Box86,
                file.emulators.box86,
                "EMUCAT_AGENT_86BOX",
                "emulators.86box",
            ),
            (
                EmulatorType::Qemu,
                file.emulators.qemu,
                "EMUCAT_AGENT_QEMU",
                "emulators.qemu",
            ),
        ];
        for (emulator, section, prefix, field) in sections {
            if let Some(config) = resolve_emulator(section, prefix, field, env)? {
                emulators.insert(emulator, config);
            }
        }

        let log_format = match (overrides.log_format, env("EMUCAT_AGENT_LOG_FORMAT")) {
            (Some(format), _) => format,
            (None, Some(value)) => parse_log_format(&value, "EMUCAT_AGENT_LOG_FORMAT")?,
            (None, None) => file
                .logging
                .format
                .as_deref()
                .map(|value| parse_log_format(value, "logging.format"))
                .transpose()?
                .unwrap_or_default(),
        };

        let log_level = overrides
            .log_level
            .clone()
            .or_else(|| env("EMUCAT_AGENT_LOG_LEVEL"))
            .or(file.logging.level)
            .unwrap_or_else(|| "info".to_owned());
        EnvFilter::try_new(&log_level).map_err(|error| ConfigError::Invalid {
            field: "logging.level",
            message: error.to_string(),
        })?;
        let agent_name = env("EMUCAT_AGENT_NAME")
            .or(file.agent.name)
            .map(|name| {
                sanitize_agent_name(&name).ok_or(ConfigError::Invalid {
                    field: "agent.name",
                    message: "must not be empty".to_owned(),
                })
            })
            .transpose()?;

        let mut restore_limits = ExtractionLimits::default();
        if let Some(files) = file.storage.restore_max_files {
            if files == 0 {
                return Err(ConfigError::Invalid {
                    field: "storage.restore_max_files",
                    message: "must be above zero".to_owned(),
                });
            }
            restore_limits.max_entries = files;
        }
        if let Some(bytes) = file.storage.restore_max_expanded_bytes {
            if bytes == 0 {
                return Err(ConfigError::Invalid {
                    field: "storage.restore_max_expanded_bytes",
                    message: "must be above zero".to_owned(),
                });
            }
            restore_limits.max_total_bytes = bytes;
            restore_limits.max_file_bytes = bytes;
        }

        Ok(Self {
            api_url: parse_api_url(&api_url)?,
            agent_name,
            emulators,
            virtualbox: resolve_virtualbox(file.platforms.virtualbox, env)?,
            state_dir: env("EMUCAT_AGENT_STATE_DIR")
                .map(PathBuf::from)
                .or(file.state.dir)
                .or_else(|| default_state_dir(env)),
            media: resolve_media(file.media)?,
            staging_dir: env("EMUCAT_AGENT_STAGING_DIR")
                .map(PathBuf::from)
                .or(file.storage.staging_dir),
            cache_dir: env("EMUCAT_AGENT_CACHE_DIR")
                .map(PathBuf::from)
                .or(file.storage.cache_dir),
            cache_max_bytes: file
                .storage
                .cache_max_bytes
                .unwrap_or(RestoreSettings::DEFAULT_CACHE_MAX_BYTES),
            restore_limits,
            execution: resolve_execution(file.execution)?,
            repositories: resolve_repositories(file.repositories)?,
            transport: file.transport.resolve(overrides.transport)?,
            log_level,
            log_format,
        })
    }
}

fn read_file(path: &Path) -> Result<FileConfig, ConfigError> {
    let text = fs::read_to_string(path).map_err(|source| ConfigError::Read {
        path: path.to_path_buf(),
        source,
    })?;
    toml::from_str(&text).map_err(|source| ConfigError::Parse {
        path: path.to_path_buf(),
        source: Box::new(source),
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Severity {
    Warning,
    Error,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ValidationIssue {
    pub severity: Severity,
    pub message: String,
}

impl fmt::Display for ValidationIssue {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let label = match self.severity {
            Severity::Warning => "warning",
            Severity::Error => "error",
        };
        write!(formatter, "{label}: {}", self.message)
    }
}

/// Normalizes `.` and `..` without touching the filesystem, for comparing configured paths.
fn lexically_normal(path: &Path) -> PathBuf {
    let mut result = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                result.pop();
            }
            other => result.push(other),
        }
    }
    result
}

/// Whether `path` is `base` or inside it. Windows paths compare case-insensitively.
fn is_within(path: &Path, base: &Path) -> bool {
    let (path, base) = (lexically_normal(path), lexically_normal(base));
    if cfg!(windows) {
        let lower = |value: &Path| PathBuf::from(value.to_string_lossy().to_lowercase());
        lower(&path).starts_with(lower(&base))
    } else {
        path.starts_with(base)
    }
}

/// Checks a loaded configuration against the machine. Reads metadata only.
pub fn validate(config: &Config) -> Vec<ValidationIssue> {
    let mut issues = Vec::new();
    let mut issues_later = Vec::new();
    let mut error = |message: String| {
        issues.push(ValidationIssue {
            severity: Severity::Error,
            message,
        });
    };

    if config.emulators.is_empty() && config.virtualbox.is_none() {
        error(
            "no emulator is configured; set a base path and executable for at least one, or \
             configure [platforms.virtualbox]"
                .into(),
        );
    }

    // Not an error: discovery reports it, and the other emulators work without VirtualBox.
    if let Some(problem) = config
        .virtualbox
        .as_ref()
        .and_then(|virtualbox| executable_problem(&virtualbox.vboxmanage))
    {
        issues_later.push(ValidationIssue {
            severity: Severity::Warning,
            message: format!("VirtualBox discovery will fail: {problem}"),
        });
    }

    for (emulator, paths) in &config.emulators {
        if !paths.base_path.is_absolute() {
            error(format!(
                "{emulator} base path must be absolute: {}",
                paths.base_path.display()
            ));
        } else if !paths.base_path.is_dir() {
            error(format!(
                "{emulator} base path is not a directory: {}",
                paths.base_path.display()
            ));
        }
        if paths.managed_86box(*emulator) {
            if !cfg!(all(windows, target_arch = "x86_64")) {
                error("managed 86Box requires Windows x64".into());
            }
        } else if !paths.executable.is_absolute() {
            error(format!(
                "{emulator} executable path must be absolute: {}",
                paths.executable.display()
            ));
        } else if !paths.executable.is_file() {
            error(format!(
                "{emulator} executable is not a file: {}",
                paths.executable.display()
            ));
        } else if let Err(problem) = crate::launcher::check_executable(*emulator, &paths.executable)
        {
            // Not an error: discovery, registration and restore work without launching anything.
            issues_later.push(ValidationIssue {
                severity: Severity::Warning,
                message: format!("{emulator} cannot be launched: {}", problem.message),
            });
        }
    }

    match &config.state_dir {
        None => error("no state directory is configured and no default is known".into()),
        Some(dir) if !dir.is_absolute() => {
            error(format!(
                "state directory must be absolute: {}",
                dir.display()
            ));
        }
        Some(dir) => {
            for (emulator, paths) in &config.emulators {
                if is_within(dir, &paths.base_path) {
                    error(format!(
                        "state directory must not be inside the {emulator} base path: {}",
                        dir.display()
                    ));
                }
            }
        }
    }

    if let Some(staging) = &config.staging_dir {
        if !staging.is_absolute() {
            error(format!(
                "staging directory must be absolute: {}",
                staging.display()
            ));
        }
        for (emulator, paths) in &config.emulators {
            if is_within(staging, &paths.base_path) {
                error(format!(
                    "staging directory must not be inside the {emulator} base path: {}",
                    staging.display()
                ));
            }
        }
    }

    if let Some(cache) = &config.cache_dir {
        if !cache.is_absolute() {
            error(format!(
                "cache directory must be absolute: {}",
                cache.display()
            ));
        }
        for (emulator, paths) in &config.emulators {
            if is_within(cache, &paths.base_path) {
                error(format!(
                    "cache directory must not be inside the {emulator} base path: {}",
                    cache.display()
                ));
            }
        }
    }

    let direct_files_required = config
        .transport
        .mode
        .is_none_or(|(mode, _)| mode.uses_sftp());
    for (id, repository) in config
        .repositories
        .iter()
        .filter(|(_, repository)| repository.transport.uses_sftp())
    {
        if !repository.private_key_path.is_absolute() {
            error(format!(
                "repository {id}: private_key_path must be absolute"
            ));
        } else if direct_files_required && !repository.private_key_path.is_file() {
            error(format!(
                "repository {id}: private key not found: {}",
                repository.private_key_path.display()
            ));
        }
        for (emulator, paths) in &config.emulators {
            if is_within(&repository.private_key_path, &paths.base_path) {
                error(format!(
                    "repository {id}: the private key must not be inside the {emulator} base path, \
                     or it could end up in an archive"
                ));
            }
        }
        if direct_files_required
            && let Some(known_hosts) = &repository.known_hosts_path
            && !known_hosts.is_file()
        {
            error(format!(
                "repository {id}: known_hosts file not found: {}",
                known_hosts.display()
            ));
        }
    }

    if config.api_url.scheme() == "http" {
        let local = config
            .api_url
            .host_str()
            .is_some_and(|host| matches!(host, "localhost" | "127.0.0.1" | "[::1]"));
        if !local {
            issues.push(ValidationIssue {
                severity: Severity::Warning,
                message: format!(
                    "server.api_url uses unencrypted http for a remote host: {}",
                    config.api_url
                ),
            });
        }
    }

    issues.extend(issues_later);
    issues
}

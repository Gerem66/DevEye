//! Persistent agent configuration (TOML).
//!
//! Stores the server endpoint, this machine's stable fingerprint, what the
//! machine's operator allows the server to order (`[policy]`), and, once
//! enrolled, the device id, the device token and the server's order-signing key.
//! The file lives at `$DEVEYE_CONFIG`, `<config-dir>/deveye/agent.toml`, or
//! `<config-dir>/deveye/instances/<name>/agent.toml` for a named instance
//! (`crate::instance`), and is read once at start: edit it (or run
//! `deveye-agent policy`), then restart the agent.

use base64::Engine;
use std::net::IpAddr;
use std::path::{Path, PathBuf};

use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::handshake::client::Request;
use tokio_tungstenite::tungstenite::http::header::AUTHORIZATION;
use tokio_tungstenite::tungstenite::http::HeaderValue;

use crate::protocol::AgentPolicy;

/// Nom du fichier de config, quand rien ne l'impose via `DEVEYE_CONFIG`.
pub const CONFIG_FILE: &str = "agent.toml";
/// Les fichiers que l'agent pose à côté de sa config. Nommés ici parce que le
/// retrait (`uninstall`) doit les balayer dans un dossier qui n'est pas
/// forcément le sien (celui de l'utilisateur derrière un `sudo`), où
/// `Config::pid_path()` et consorts ne pointent pas.
pub const SIBLING_FILES: [&str; 4] = ["agent.pid", "agent.log", "agent.state", "agent.pause"];
/// Encadrement du nom d'un cache de scan CloudSync : `sync-<shareId>.index.json`.
/// Un partage par fichier, donc un balayage par motif et non par nom.
pub const SYNC_INDEX_PREFIX: &str = "sync-";
pub const SYNC_INDEX_SUFFIX: &str = ".index.json";
/// This machine's X25519 private key (see `device_key`). The file keeps the
/// name it had when CloudSync alone used it: renaming it would orphan every
/// share secret already sealed for the key it holds.
pub const DEVICE_KEY_FILE: &str = "sync-device.key";

/// The server an agent links to when nothing names one. A self-hosted build
/// sets `DEVEYE_DEFAULT_SERVER` at compile time.
pub const DEFAULT_SERVER: &str = match option_env!("DEVEYE_DEFAULT_SERVER") {
    Some(server) => server,
    None => "https://app.deveye.fr",
};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Config {
    /// HTTP base URL of the DevEye server, e.g. `https://deveye.example.com`.
    pub server: String,
    /// Human-friendly device name (defaults to the hostname).
    pub name: String,
    /// Stable machine fingerprint (machine-id based).
    pub fingerprint: String,
    /// Server-assigned device id (set after enrollment).
    #[serde(default)]
    pub device_id: Option<String>,
    /// Device token (set after enrollment, replaced when the server rotates it).
    #[serde(default)]
    pub device_token: Option<String>,
    /// Base64 Ed25519 public key of the server's order-signing key, pinned at
    /// enrollment. Without it, every order that must be signed is refused.
    #[serde(default)]
    pub order_key: Option<String>,
    /// Plain http to a remote server, accepted knowingly (`link --insecure-plaintext`).
    /// Kept in the config so a service or a detached run inherits the choice.
    #[serde(default)]
    pub allow_plaintext: bool,
    /// CloudSync roots this machine accepts. Empty: any directory that is not a
    /// system one. A share whose root is elsewhere is refused.
    #[serde(default)]
    pub sync_roots: Vec<String>,
    /// Hosts beyond this machine that a tunnel may reach (a database on the
    /// LAN), as names or IPs. Empty: this machine's loopback only.
    #[serde(default)]
    pub tunnel_targets: Vec<String>,
    /// What the server may order here. Kept last: TOML wants tables after values.
    #[serde(default)]
    pub policy: Policy,
}

/// What this machine's operator allows the server to order. No frame maps to
/// it: it is the one thing on the device the server does not decide. Nothing
/// is allowed until the operator says so: a key left out is `false`, and the
/// machine is only monitored.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Policy {
    /// `term.open`: an interactive shell.
    pub allow_terminal: bool,
    /// `term.open` when the shell would be root's (an elevated one on
    /// Windows): the agent runs privileged, and the session names no account
    /// or one of uid 0. Needs `allow_terminal` too.
    pub allow_terminal_root: bool,
    /// `files.list`, `files.analyze`, `files.search`, `files.download`,
    /// `files.archive`: browsing, searching and downloading files.
    pub allow_files_read: bool,
    /// `files.mutate`, `files.upload`: delete, rename, create, write.
    pub allow_files_write: bool,
    /// `agent.power`: shut down, reboot, suspend, lock.
    pub allow_power: bool,
    /// `pkg.upgrade`: system package upgrades.
    pub allow_pkg_upgrade: bool,
    /// `agent.service` `elevate`: asking the desktop to make the agent a root service.
    pub allow_service_elevate: bool,
    /// `agent.destroy`: wiping the agent's config and binary on device deletion.
    pub allow_destroy: bool,
    /// `docker.action`: every container action (start, stop, remove, prune, deploy).
    pub allow_docker: bool,
    /// `docker.action` `composeDeploy`: pulling a compose service's image and
    /// recreating it, what a deployment from the server does. Needs `allow_docker` too.
    pub allow_docker_deploy: bool,
    /// `sync.*`: CloudSync shares, the server reading and writing a synced folder.
    pub allow_sync: bool,
    /// `tunnel.open`: a module reaching a service of this machine (a database
    /// on its loopback, or a host of `tunnel_targets`).
    pub allow_tunnel: bool,
}

/// One switch of `[policy]`, as the command line names it
/// (`--allow terminal,files-read`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, clap::ValueEnum)]
pub enum PolicyKey {
    Terminal,
    TerminalRoot,
    FilesRead,
    FilesWrite,
    Power,
    PkgUpgrade,
    ServiceElevate,
    Destroy,
    Docker,
    DockerDeploy,
    Sync,
    Tunnel,
    /// Every switch at once.
    All,
}

impl PolicyKey {
    /// The switches themselves, `all` aside.
    pub const SWITCHES: [PolicyKey; 12] = [
        PolicyKey::Terminal,
        PolicyKey::TerminalRoot,
        PolicyKey::FilesRead,
        PolicyKey::FilesWrite,
        PolicyKey::Power,
        PolicyKey::PkgUpgrade,
        PolicyKey::ServiceElevate,
        PolicyKey::Destroy,
        PolicyKey::Docker,
        PolicyKey::DockerDeploy,
        PolicyKey::Sync,
        PolicyKey::Tunnel,
    ];

    /// The key in `agent.toml`.
    pub fn toml_key(self) -> &'static str {
        match self {
            PolicyKey::Terminal => "allow_terminal",
            PolicyKey::TerminalRoot => "allow_terminal_root",
            PolicyKey::FilesRead => "allow_files_read",
            PolicyKey::FilesWrite => "allow_files_write",
            PolicyKey::Power => "allow_power",
            PolicyKey::PkgUpgrade => "allow_pkg_upgrade",
            PolicyKey::ServiceElevate => "allow_service_elevate",
            PolicyKey::Destroy => "allow_destroy",
            PolicyKey::Docker => "allow_docker",
            PolicyKey::DockerDeploy => "allow_docker_deploy",
            PolicyKey::Sync => "allow_sync",
            PolicyKey::Tunnel => "allow_tunnel",
            PolicyKey::All => "all",
        }
    }

    /// What it covers, for the operator reading `status` or `policy`.
    pub fn label(self) -> &'static str {
        match self {
            PolicyKey::Terminal => "terminal",
            PolicyKey::TerminalRoot => "root terminal",
            PolicyKey::FilesRead => "file browsing and downloads",
            PolicyKey::FilesWrite => "file writes",
            PolicyKey::Power => "power",
            PolicyKey::PkgUpgrade => "package upgrades",
            PolicyKey::ServiceElevate => "elevation",
            PolicyKey::Destroy => "remote removal",
            PolicyKey::Docker => "container actions",
            PolicyKey::DockerDeploy => "deployments",
            PolicyKey::Sync => "CloudSync shares",
            PolicyKey::Tunnel => "tunnels to local services",
            PolicyKey::All => "everything",
        }
    }

    fn refusal(self) -> String {
        format!(
            "refused by local policy ({} = false in agent.toml)",
            self.toml_key()
        )
    }

    /// `all` stands for every switch.
    fn expand(keys: &[PolicyKey]) -> impl Iterator<Item = PolicyKey> + '_ {
        keys.iter().flat_map(|&key| {
            if key == PolicyKey::All {
                PolicyKey::SWITCHES.to_vec()
            } else {
                vec![key]
            }
        })
    }

    /// The switches an order needs, every one of them.
    fn gating(command: &str, action: Option<&str>) -> &'static [PolicyKey] {
        use PolicyKey::*;
        match command {
            "term.open" => &[Terminal],
            "files.list" | "files.analyze" | "files.search" | "files.download"
            | "files.archive" => &[FilesRead],
            "files.mutate" | "files.upload" | "files.put" => &[FilesWrite],
            "agent.power" => &[Power],
            "pkg.upgrade" => &[PkgUpgrade],
            "agent.service" if action == Some("elevate") => &[ServiceElevate],
            "agent.destroy" => &[Destroy],
            "docker.action" if action == Some("composeDeploy") => &[Docker, DockerDeploy],
            "docker.action" => &[Docker],
            c if c.starts_with("sync.") => &[Sync],
            "tunnel.open" => &[Tunnel],
            _ => &[],
        }
    }
}

impl Policy {
    fn switch(&mut self, key: PolicyKey) -> &mut bool {
        match key {
            PolicyKey::Terminal => &mut self.allow_terminal,
            PolicyKey::TerminalRoot => &mut self.allow_terminal_root,
            PolicyKey::FilesRead => &mut self.allow_files_read,
            PolicyKey::FilesWrite => &mut self.allow_files_write,
            PolicyKey::Power => &mut self.allow_power,
            PolicyKey::PkgUpgrade => &mut self.allow_pkg_upgrade,
            PolicyKey::ServiceElevate => &mut self.allow_service_elevate,
            PolicyKey::Destroy => &mut self.allow_destroy,
            PolicyKey::Docker => &mut self.allow_docker,
            PolicyKey::DockerDeploy => &mut self.allow_docker_deploy,
            PolicyKey::Sync => &mut self.allow_sync,
            PolicyKey::Tunnel => &mut self.allow_tunnel,
            PolicyKey::All => unreachable!("`all` is expanded before it reaches a switch"),
        }
    }

    fn get(&self, key: PolicyKey) -> bool {
        match key {
            PolicyKey::Terminal => self.allow_terminal,
            PolicyKey::TerminalRoot => self.allow_terminal_root,
            PolicyKey::FilesRead => self.allow_files_read,
            PolicyKey::FilesWrite => self.allow_files_write,
            PolicyKey::Power => self.allow_power,
            PolicyKey::PkgUpgrade => self.allow_pkg_upgrade,
            PolicyKey::ServiceElevate => self.allow_service_elevate,
            PolicyKey::Destroy => self.allow_destroy,
            PolicyKey::Docker => self.allow_docker,
            PolicyKey::DockerDeploy => self.allow_docker_deploy,
            PolicyKey::Sync => self.allow_sync,
            PolicyKey::Tunnel => self.allow_tunnel,
            PolicyKey::All => unreachable!("`all` is expanded before it reaches a switch"),
        }
    }

    /// Whether this switch (or, for `all`, every switch) is allowed.
    pub fn allows(&self, key: PolicyKey) -> bool {
        PolicyKey::expand(&[key]).all(|k| self.get(k))
    }

    /// Refuse these switches. Returns whether anything changed.
    pub fn deny(&mut self, keys: &[PolicyKey]) -> bool {
        self.set(keys, false)
    }

    /// Allow these switches. Returns whether anything changed.
    pub fn allow(&mut self, keys: &[PolicyKey]) -> bool {
        self.set(keys, true)
    }

    fn set(&mut self, keys: &[PolicyKey], value: bool) -> bool {
        let mut changed = false;
        for key in PolicyKey::expand(keys) {
            let switch = self.switch(key);
            changed |= *switch != value;
            *switch = value;
        }
        changed
    }

    /// The switches this machine allows.
    pub fn allowed(&self) -> Vec<PolicyKey> {
        PolicyKey::SWITCHES
            .into_iter()
            .filter(|&key| self.allows(key))
            .collect()
    }

    /// Whether the server may get a shell by writing a file (a CloudSync share
    /// reaching `.ssh` or a shell startup file): the terminal, and the root one
    /// on a privileged agent, which writes anywhere.
    pub fn allows_shell_writes(&self, privileged: bool) -> bool {
        self.allow_terminal && (!privileged || self.allow_terminal_root)
    }

    /// The policy as the device report carries it, so the server UI can grey out
    /// what this machine will refuse.
    pub fn wire(&self) -> AgentPolicy {
        AgentPolicy {
            terminal: self.allow_terminal,
            terminal_root: self.allow_terminal_root,
            files_read: self.allow_files_read,
            files_write: self.allow_files_write,
            power: self.allow_power,
            pkg_upgrade: self.allow_pkg_upgrade,
            service_elevate: self.allow_service_elevate,
            destroy: self.allow_destroy,
            docker: self.allow_docker,
            docker_deploy: self.allow_docker_deploy,
            sync: self.allow_sync,
            tunnel: self.allow_tunnel,
        }
    }

    /// Why this order is refused here, or `None` when the policy allows it.
    /// `action` is the `action` field of the order, for the switches that cover
    /// one action of a command (`agent.service` `elevate`, `docker.action`
    /// `composeDeploy`).
    pub fn refusal(&self, command: &str, action: Option<&str>) -> Option<String> {
        let key = PolicyKey::gating(command, action)
            .iter()
            .find(|&&key| !self.allows(key))?;
        Some(key.refusal())
    }

    /// Why a root shell is refused here, or `None` when the policy allows one.
    pub fn root_terminal_refusal(&self) -> Option<String> {
        (!self.allow_terminal_root).then(|| {
            format!(
                "{}: the agent runs as root, name an account for the terminal",
                PolicyKey::TerminalRoot.refusal()
            )
        })
    }
}

/// How the agent reaches its server.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Transport {
    Tls,
    /// Plain http to this very machine: nothing leaves it.
    PlaintextLoopback,
    /// Plain http over a network: the token, every file and every keystroke of a
    /// remote shell travel in clear.
    PlaintextRemote,
}

/// Whether this process runs as root (an elevated token on Windows). Asked
/// once: on Windows the answer spawns a process.
pub fn privileged() -> bool {
    static PRIVILEGED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *PRIVILEGED.get_or_init(crate::report::is_privileged)
}

#[cfg(unix)]
const SYSTEM_ENROLLMENT_HINT: &str = "under sudo the agent uses the system service's enrollment, \
     not this account's: run it without sudo to use the account's";
#[cfg(windows)]
const SYSTEM_ENROLLMENT_HINT: &str = "in an administrator PowerShell the agent uses the system \
     service's enrollment, not this account's: run it from a non-elevated PowerShell to use the account's";

impl Config {
    /// `$DEVEYE_CONFIG`, else the system service's enrollment for a privileged
    /// process (so `sudo deveye-agent policy` reaches it), else this account's,
    /// for the instance this process acts for.
    pub fn path() -> PathBuf {
        if let Ok(p) = std::env::var("DEVEYE_CONFIG") {
            return PathBuf::from(p);
        }
        if privileged() {
            let system = crate::system_dir::config_path();
            if system.exists() {
                return system;
            }
        }
        crate::instance::dir_under(&Self::user_root(), crate::instance::current().as_deref())
            .join(CONFIG_FILE)
    }

    /// `<config-dir>/deveye`: this account's default enrollment, and the
    /// folder of its named instances.
    pub fn user_root() -> PathBuf {
        dirs::config_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join("deveye")
    }

    pub fn load() -> Result<Self> {
        let path = Self::path();
        let parsed = Self::read(&path);
        // Elevated by habit, one reaches the system service's enrollment
        // without having asked for it: say so, and how to reach one's own.
        let implicit = std::env::var_os("DEVEYE_CONFIG").is_none()
            && privileged()
            && path == crate::system_dir::config_path();
        if implicit {
            return parsed.context(SYSTEM_ENROLLMENT_HINT);
        }
        parsed
    }

    /// The config at `path`, whichever instance it belongs to.
    pub fn read(path: &Path) -> Result<Self> {
        std::fs::read_to_string(path)
            .with_context(|| format!("reading config at {}", path.display()))
            .and_then(|raw| toml::from_str::<Config>(&raw).context("parsing agent.toml"))
    }

    pub fn exists() -> bool {
        Self::path().exists()
    }

    /// PID file for a backgrounded `run --detach`, alongside the config.
    pub fn pid_path() -> PathBuf {
        Self::sibling(SIBLING_FILES[0])
    }

    /// Log file used when running detached.
    pub fn log_path() -> PathBuf {
        Self::sibling(SIBLING_FILES[1])
    }

    /// Runtime-state file the running agent records (pid + the account it runs as),
    /// so out-of-process commands like `status` report *its* facts. Alongside config.
    pub fn state_path() -> PathBuf {
        Self::sibling(SIBLING_FILES[2])
    }

    /// The pause marker (`crate::pause`). Alongside config.
    pub fn pause_path() -> PathBuf {
        Self::sibling(SIBLING_FILES[3])
    }

    /// CloudSync per-share scan cache (relPath → size/mtime/hash), so unchanged
    /// files aren't rehashed on every scan. Alongside config.
    pub fn sync_index_path(share_id: i64) -> PathBuf {
        Self::sibling(&format!("{SYNC_INDEX_PREFIX}{share_id}{SYNC_INDEX_SUFFIX}"))
    }

    /// This machine's key pair. Alongside config.
    pub fn device_key_path() -> PathBuf {
        Self::sibling(DEVICE_KEY_FILE)
    }

    fn sibling(name: &str) -> PathBuf {
        Self::path()
            .parent()
            .map(|p| p.join(name))
            .unwrap_or_else(|| PathBuf::from(name))
    }

    pub fn save(&self) -> Result<()> {
        let path = Self::path();
        if let Some(parent) = path.parent() {
            private_dir(parent)
                .with_context(|| format!("creating config dir {}", parent.display()))?;
        }
        let toml = toml::to_string_pretty(self).context("serializing config")?;
        write_private(&path, toml.as_bytes())
            .with_context(|| format!("writing {}", path.display()))?;
        Ok(())
    }

    /// The device a token was issued to (its `sub`), read without verifying the
    /// token: only the server can, and it is the server's claim about which
    /// machine this is that the agent checks against its own enrollment.
    pub fn token_subject(token: &str) -> Option<String> {
        let payload = token.split('.').nth(1)?;
        let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .decode(payload)
            .ok()?;
        let claims: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
        claims.get("sub")?.as_str().map(str::to_string)
    }

    /// Write a rotated device token into the file as it is on disk now, not as
    /// this process loaded it: what the operator changed meanwhile (`[policy]`)
    /// stays. Refused when the file holds another enrollment (a re-link since):
    /// the rotated token then belongs to no one.
    pub fn persist_rotated_token(device_id: &str, token: &str) -> Result<()> {
        let mut on_disk = Self::load()?;
        if on_disk.device_id.as_deref() != Some(device_id) {
            bail!("agent.toml now holds another enrollment");
        }
        on_disk.device_token = Some(token.to_string());
        on_disk.save()
    }

    /// Is this path the agent's own directory, inside it, or one of its
    /// parents? The server may read and write files on this machine, never the
    /// file that says what it may do, nor the token it holds: renaming or
    /// deleting a parent, or archiving one, reaches it just as well. The whole
    /// `deveye` folder counts, with every instance in it: the server of one
    /// instance must not read the token of another run by the same account.
    pub fn is_own_path(path: &Path) -> bool {
        Self::own_dirs().iter().any(|dir| covers(dir, path))
    }

    /// The agent's own folders, resolved: the account's `deveye` folder, the
    /// root of the instance this process runs, and the system one for a
    /// privileged agent.
    pub fn own_dirs() -> Vec<PathBuf> {
        let mut dirs = vec![Self::user_root()];
        if let Some(dir) = Self::path().parent() {
            dirs.push(crate::instance::root_of(dir).to_path_buf());
        }
        if privileged() {
            dirs.push(crate::system_dir::root());
        }
        dirs.into_iter()
            .map(|dir| dir.canonicalize().unwrap_or(dir))
            .collect()
    }

    /// Is this path one of the agent's own folders, or inside one? A parent
    /// does not count, unlike [`Self::is_own_path`]: listing or searching it
    /// stays possible, the walk just never enters the folder.
    pub fn is_inside_own_dir(path: &Path) -> bool {
        let real = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
        inside_any(&Self::own_dirs(), &real)
    }

    /// Wipe every local trace of this enrollment: the config (which holds the
    /// device token), the files beside it (PID, log, state, CloudSync key and
    /// scan caches, tray markers), and best-effort the executable, unless
    /// `keep_binary` (another instance runs on it). The autostart service is the
    /// caller's business (`commands::handle_destroy`).
    ///
    /// Only the config removal is mandatory: on failure the error is returned so
    /// the server aborts the deletion. On Unix a running process can unlink its
    /// own binary (the inode lives until exit); Windows locks a running
    /// executable, so the binary is left in place there.
    pub fn self_destruct(keep_binary: bool) -> Result<()> {
        let config = Self::path();
        if config.exists() {
            std::fs::remove_file(&config)
                .with_context(|| format!("removing config {}", config.display()))?;
        }
        if let Some(dir) = config.parent() {
            for path in crate::uninstall::own_files(dir) {
                let _ = std::fs::remove_file(path);
            }
            crate::instance::remove_empty_dirs(dir);
        }
        if keep_binary {
            return Ok(());
        }
        if let Ok(exe) = std::env::current_exe() {
            let _ = std::fs::remove_file(&exe);
        }
        Ok(())
    }

    /// The WebSocket handshake to the server. The token travels in the
    /// `Authorization` header: a URL ends up in the access log of every proxy on
    /// the way, and this token opens a shell on this machine.
    pub fn ws_request(&self) -> Result<Request> {
        let token = self
            .device_token
            .as_ref()
            .context("device token missing; run `deveye-agent link <code>` first")?;
        let base = self.server.trim_end_matches('/');
        let ws_base = if let Some(rest) = base.strip_prefix("https://") {
            format!("wss://{rest}")
        } else if let Some(rest) = base.strip_prefix("http://") {
            format!("ws://{rest}")
        } else {
            bail!("server URL must start with http:// or https://");
        };
        let mut request = format!("{ws_base}/agent")
            .into_client_request()
            .context("building the WebSocket request")?;
        let value = HeaderValue::from_str(&format!("Bearer {token}"))
            .context("device token is not a valid header value")?;
        request.headers_mut().insert(AUTHORIZATION, value);
        Ok(request)
    }

    pub fn transport(&self) -> Result<Transport> {
        let base = self.server.trim_end_matches('/');
        if base.starts_with("https://") {
            return Ok(Transport::Tls);
        }
        let Some(rest) = base.strip_prefix("http://") else {
            bail!("server URL must start with http:// or https://");
        };
        let authority = rest.split('/').next().unwrap_or("");
        Ok(if is_loopback_authority(authority) {
            Transport::PlaintextLoopback
        } else {
            Transport::PlaintextRemote
        })
    }

    /// Refuse plain http to anything but this machine, unless the operator opted
    /// in (`link --insecure-plaintext`, kept as `allow_plaintext`, or
    /// `DEVEYE_ALLOW_PLAINTEXT=1`).
    pub fn check_transport(&self) -> Result<Transport> {
        let transport = self.transport()?;
        if transport == Transport::PlaintextRemote && !plaintext_allowed(self.allow_plaintext) {
            bail!(
                "refusing plaintext http:// to a non-loopback host ({}): the device token and \
                 everything the server orders would travel in clear. Use https://, or opt in by \
                 re-linking with --insecure-plaintext (or DEVEYE_ALLOW_PLAINTEXT=1)",
                self.server
            );
        }
        Ok(transport)
    }
}

/// Is the resolved `path` one of `dirs`, or inside one?
pub fn inside_any(dirs: &[PathBuf], path: &Path) -> bool {
    dirs.iter().any(|dir| path.starts_with(dir))
}

/// Is `path` the folder `dir`, inside it, or one of its parents? The target
/// may not exist yet: its deepest existing ancestor is resolved.
fn covers(dir: &Path, path: &Path) -> bool {
    let dir = dir.canonicalize().unwrap_or_else(|_| dir.to_path_buf());
    let mut probe = path.to_path_buf();
    loop {
        if let Ok(real) = probe.canonicalize() {
            return real.starts_with(&dir) || dir.starts_with(&real);
        }
        if !probe.pop() {
            return path.starts_with(&dir) || dir.starts_with(path);
        }
    }
}

pub fn plaintext_allowed(flag: bool) -> bool {
    flag || std::env::var("DEVEYE_ALLOW_PLAINTEXT").as_deref() == Ok("1")
}

/// `host[:port]` of a URL: is the host this machine?
fn is_loopback_authority(authority: &str) -> bool {
    let host = if let Some(rest) = authority.strip_prefix('[') {
        rest.split(']').next().unwrap_or("")
    } else {
        authority.rsplit_once(':').map_or(authority, |(h, _)| h)
    };
    if host.eq_ignore_ascii_case("localhost") {
        return true;
    }
    host.parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback())
}

/// Create (or truncate) a file only its owner can read: the config holds the
/// device token, the log may hold server frames, the sync index lists every file
/// of a share. No-op on the mode outside Unix.
pub fn write_private(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let mut file = open_private(path, true)?;
    file.write_all(bytes)
}

/// Open a file only its owner can read, truncating it or appending to it.
pub fn open_private(path: &Path, truncate: bool) -> std::io::Result<std::fs::File> {
    let mut options = std::fs::OpenOptions::new();
    options.create(true).write(true);
    if truncate {
        options.truncate(true);
    } else {
        options.append(true);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let file = options.open(path)?;
    // A file that predates this mode keeps its old one: tighten it too.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = file.set_permissions(std::fs::Permissions::from_mode(0o600));
    }
    Ok(file)
}

/// Create the agent's directory, readable by its owner alone.
pub fn private_dir(path: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(server: &str) -> Config {
        Config {
            server: server.to_string(),
            name: "test".into(),
            fingerprint: "fp".into(),
            device_id: None,
            device_token: Some("tok".into()),
            order_key: None,
            allow_plaintext: false,
            sync_roots: Vec::new(),
            tunnel_targets: Vec::new(),
            policy: Policy::default(),
        }
    }

    #[test]
    fn plaintext_is_refused_off_loopback() {
        assert_eq!(
            config("https://deveye.example.com").transport().unwrap(),
            Transport::Tls
        );
        for local in [
            "http://localhost:3000",
            "http://127.0.0.1:3000/",
            "http://[::1]:3000",
        ] {
            assert_eq!(
                config(local).transport().unwrap(),
                Transport::PlaintextLoopback,
                "{local}"
            );
            assert!(config(local).check_transport().is_ok());
        }
        for remote in [
            "http://box.internal",
            "http://192.168.1.10:3000",
            "http://localhost.evil.test",
        ] {
            assert_eq!(
                config(remote).transport().unwrap(),
                Transport::PlaintextRemote,
                "{remote}"
            );
            assert!(config(remote).check_transport().is_err());
            let opted_in = Config {
                allow_plaintext: true,
                ..config(remote)
            };
            assert!(opted_in.check_transport().is_ok());
        }
        assert!(config("ftp://x").transport().is_err());
    }

    #[test]
    fn the_guard_covers_every_instance_of_the_folder() {
        let base = tempfile::tempdir().unwrap();
        let root = base.path().join("deveye");
        let nas = crate::instance::dir_under(&root, Some("nas"));
        std::fs::create_dir_all(&nas).unwrap();
        std::fs::write(nas.join(CONFIG_FILE), "").unwrap();
        let guarded = crate::instance::root_of(&nas);
        assert!(covers(guarded, &nas.join(CONFIG_FILE)));
        assert!(
            covers(guarded, &root.join(CONFIG_FILE)),
            "the default one too"
        );
        assert!(covers(guarded, &nas.join("not-yet.txt")));
        assert!(covers(guarded, base.path()), "a parent reaches it as well");
        let sibling = base.path().join("deveye-notes");
        std::fs::create_dir_all(&sibling).unwrap();
        assert!(!covers(guarded, &sibling));
    }

    #[test]
    fn the_token_travels_in_a_header_never_in_the_url() {
        let request = config("https://deveye.example.com/").ws_request().unwrap();
        assert_eq!(request.uri().to_string(), "wss://deveye.example.com/agent");
        assert_eq!(request.headers().get(AUTHORIZATION).unwrap(), "Bearer tok");
    }

    fn open() -> Policy {
        let mut policy = Policy::default();
        policy.allow(&[PolicyKey::All]);
        policy
    }

    #[test]
    fn policy_refuses_each_gated_order_and_nothing_else() {
        let cases = [
            ("term.open", None, PolicyKey::Terminal),
            ("files.list", None, PolicyKey::FilesRead),
            ("files.analyze", None, PolicyKey::FilesRead),
            ("files.search", None, PolicyKey::FilesRead),
            ("files.download", None, PolicyKey::FilesRead),
            ("files.archive", None, PolicyKey::FilesRead),
            ("files.mutate", None, PolicyKey::FilesWrite),
            ("files.upload", None, PolicyKey::FilesWrite),
            ("files.put", None, PolicyKey::FilesWrite),
            ("agent.power", None, PolicyKey::Power),
            ("pkg.upgrade", None, PolicyKey::PkgUpgrade),
            ("agent.service", Some("elevate"), PolicyKey::ServiceElevate),
            ("agent.destroy", None, PolicyKey::Destroy),
            ("docker.action", Some("restart"), PolicyKey::Docker),
            (
                "docker.action",
                Some("composeDeploy"),
                PolicyKey::DockerDeploy,
            ),
            ("sync.config", None, PolicyKey::Sync),
            ("sync.applyChunk", None, PolicyKey::Sync),
            ("tunnel.open", None, PolicyKey::Tunnel),
        ];
        for (command, action, key) in cases {
            let why = Policy::default().refusal(command, action).expect(command);
            assert!(why.contains("= false in agent.toml"), "{why}");
            assert!(
                open().refusal(command, action).is_none(),
                "{command} allowed once every switch is"
            );
            let mut closed = open();
            closed.deny(&[key]);
            let why = closed.refusal(command, action).expect(command);
            assert!(why.contains(key.toml_key()), "{why}");
        }
        // A deployment is a container action: refusing Docker refuses it too.
        let mut no_docker = open();
        no_docker.deny(&[PolicyKey::Docker]);
        assert!(no_docker
            .refusal("docker.action", Some("composeDeploy"))
            .is_some());

        // What the policy does not name stays allowed, even fully closed.
        let closed = Policy::default();
        for command in [
            "agent.collect",
            "chan.data",
            "agent.update",
            "docker.inventory",
        ] {
            assert!(closed.refusal(command, None).is_none(), "{command}");
        }
        assert!(closed
            .refusal("agent.service", Some("autostart-on"))
            .is_none());
    }

    #[test]
    fn a_root_shell_takes_its_own_switch_on_top_of_the_terminal() {
        let mut policy = Policy::default();
        policy.allow(&[PolicyKey::Terminal]);
        assert!(policy.refusal("term.open", None).is_none());
        let why = policy.root_terminal_refusal().unwrap();
        assert!(why.contains("allow_terminal_root"), "{why}");
        assert!(policy.allows_shell_writes(false));
        assert!(!policy.allows_shell_writes(true));

        policy.allow(&[PolicyKey::TerminalRoot]);
        assert!(policy.root_terminal_refusal().is_none());
        assert!(policy.allows_shell_writes(true));

        // The root switch alone opens nothing.
        policy.deny(&[PolicyKey::Terminal]);
        assert!(policy.refusal("term.open", None).is_some());
        assert!(!policy.allows_shell_writes(true) && !policy.allows_shell_writes(false));
    }

    #[test]
    fn allow_and_deny_report_whether_anything_changed() {
        let mut policy = Policy::default();
        assert!(policy.allow(&[PolicyKey::Terminal, PolicyKey::Power]));
        assert!(!policy.allow(&[PolicyKey::Terminal]));
        assert_eq!(
            policy.allowed(),
            vec![PolicyKey::Terminal, PolicyKey::Power]
        );
        assert!(!policy.allows(PolicyKey::All));
        assert!(policy.allow(&[PolicyKey::All]));
        assert!(policy.allows(PolicyKey::All));
        assert!(policy.deny(&[PolicyKey::All]));
        assert_eq!(policy, Policy::default());
    }

    #[test]
    fn a_config_without_policy_allows_nothing_and_a_key_left_out_stays_refused() {
        let old = r#"
            server = "https://x"
            name = "n"
            fingerprint = "f"
            secret_key = "legacy"
            public_key = "legacy"
        "#;
        let cfg: Config = toml::from_str(old).unwrap();
        assert!(cfg.policy.allowed().is_empty());
        assert!(cfg.order_key.is_none());

        // What a machine linked before the root switch wrote: its eleven keys,
        // and not that one.
        let written: Config = toml::from_str(
            "server = \"https://x\"\nname = \"n\"\nfingerprint = \"f\"\n[policy]\nallow_terminal = true\nallow_power = true\n",
        )
        .unwrap();
        assert_eq!(
            written.policy.allowed(),
            vec![PolicyKey::Terminal, PolicyKey::Power]
        );
        assert!(!written.policy.allow_terminal_root);
    }
}

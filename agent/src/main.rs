//! DevEye Agent: lightweight cross-platform monitoring daemon (Linux, macOS,
//! Windows). The subcommands are documented on `Command`.

mod archive;
mod authlog;
mod channel;
mod channels;
mod commands;
mod config;
mod device_key;
mod docker;
mod elevate;
mod enroll;
mod exclusions;
mod files;
mod identity;
mod instance;
mod integrity;
mod link;
mod live_status;
mod logs;
mod metrics;
mod orders;
mod ownership;
mod packages;
mod pause;
mod policy_cmd;
mod power;
mod protocol;
mod report;
mod runner;
mod service;
mod sockets;
mod state;
mod streams;
mod sync;
mod system_dir;
mod terminal;
mod tray;
mod tunnel;
mod uninstall;
mod update;
#[cfg(windows)]
mod winreg;

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

// musl's allocator keeps what a sync scan frees (every path of the share, many
// times over): the agent sat on gigabytes of dead strings. mimalloc returns it.
#[cfg(target_env = "musl")]
#[global_allocator]
static GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;

/// Whether this process is supervised by a service manager (systemd/launchd/task),
/// set once at startup from `run --managed`. A supervised agent exits on
/// self-update and lets the manager relaunch it (`update::restart_and_exit`),
/// and must hand off before its own service is removed when autostart is disabled.
static MANAGED: OnceLock<bool> = OnceLock::new();

pub fn managed() -> bool {
    *MANAGED.get().unwrap_or(&false)
}

/// The local policy and the transport, as loaded at start: what the device
/// report says of this agent (`report::agent_info`).
static POLICY: OnceLock<config::Policy> = OnceLock::new();
static INSECURE_TRANSPORT: OnceLock<bool> = OnceLock::new();

pub fn policy() -> config::Policy {
    POLICY.get().cloned().unwrap_or_default()
}

pub fn insecure_transport() -> bool {
    *INSECURE_TRANSPORT.get().unwrap_or(&false)
}
use std::process::{Command as PCommand, Stdio};

use anyhow::{Context, Result};
use clap::{Parser, Subcommand};
use tracing_subscriber::EnvFilter;

use crate::config::{Config, PolicyKey};
use crate::link::LinkOptions;
use crate::runner::RunOptions;

#[derive(Parser)]
#[command(name = "deveye-agent", version = env!("DEVEYE_VERSION"), about = "DevEye monitoring agent")]
struct Cli {
    /// Act on a named instance: this machine linked to one more DevEye server,
    /// beside its default enrollment, with its own config, service and policy.
    #[arg(long, global = true, env = "DEVEYE_INSTANCE", value_parser = instance::parse)]
    instance: Option<String>,
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Enroll this machine using a link code from the DevEye UI.
    Link {
        /// The link code (e.g. ABCD-EFGH).
        #[arg(env = "DEVEYE_LINK_CODE", hide_env_values = true)]
        code: String,
        #[command(flatten)]
        options: LinkOptions,
        /// Then install the autostart service and start it: a system service
        /// when run as root, a per-user one otherwise.
        #[arg(long)]
        autostart: bool,
        /// Linked to another server already: move this machine to this one,
        /// keeping its identity and local settings (a server reached at a new
        /// address too).
        #[arg(long = "move")]
        moving: bool,
    },
    /// Run the monitoring loop. Foreground by default.
    Run {
        /// Collect and send a single cycle, then exit (quick test).
        #[arg(long)]
        once: bool,
        /// Initial seconds between metric samples (bootstrap only; the real
        /// cadence is set per-device from the DevEye UI and pushed on connect).
        #[arg(long, default_value_t = 30)]
        interval: u64,
        /// Run in the background and write a PID file.
        #[arg(long)]
        detach: bool,
        /// Internal: set by the installed service so a self-update exits cleanly
        /// (the manager restarts us) instead of re-spawning a detached child.
        #[arg(long)]
        managed: bool,
        /// Use this config file instead of the default location. Baked into the
        /// service definition so a system service finds the enrolled config.
        #[arg(long)]
        config: Option<String>,
        /// Not linked yet, the agent enrolls with `DEVEYE_LINK_CODE` and these.
        /// Once linked, only `--deny` acts: its refusals are added at start.
        #[command(flatten, next_help_heading = "Linking (with DEVEYE_LINK_CODE)")]
        link: LinkOptions,
    },
    /// Show or change what the server may order on this machine.
    Policy {
        /// Allow these kinds of orders (comma-separated, or `all`).
        #[arg(long, value_enum, value_delimiter = ',')]
        allow: Vec<PolicyKey>,
        /// Refuse these kinds of orders (comma-separated, or `all` for
        /// monitoring only).
        #[arg(long, value_enum, value_delimiter = ',')]
        deny: Vec<PolicyKey>,
        /// Use this config file instead of the default location.
        #[arg(long)]
        config: Option<String>,
    },
    /// Stop the running agent: the installed service until the next boot or
    /// login, or a backgrounded one (`run --detach`).
    Stop,
    /// Pause the agent: it keeps a control session with the server but
    /// monitors nothing and takes no order until `resume` or the end of
    /// `--for`. A pause survives a restart of the agent and of the machine.
    Pause {
        /// How long: `30m`, `1h`, `4h`, `24h`, `2d`. Without it, until `resume`.
        #[arg(long = "for", value_name = "DURATION")]
        duration: Option<String>,
    },
    /// End a pause: the agent resumes monitoring at once.
    Resume,
    /// Print local enrollment and running status.
    Status,
    /// Manage the autostart service (persistence across reboots).
    Service {
        #[command(subcommand)]
        action: ServiceCmd,
    },
    /// The DevEye icon in the desktop's notification area.
    Tray {
        #[command(subcommand)]
        action: TrayCmd,
    },
    /// List detected package managers + their pending updates (diagnostic).
    Packages,
    /// Forget the local enrollment (deletes the config + token).
    Unlink,
    /// Remove the agent entirely, every instance: autostart, config, token,
    /// caches, binary.
    ///
    /// `unlink` oublie l'enrôlement et laisse tout le reste en place ; celle-ci
    /// retire la machine de l'équation : démarrage automatique, linger, agent en
    /// marche, config, jeton, journal, caches, et le binaire lui-même.
    ///
    /// Elle ne touche pas au serveur : l'appareil et son historique restent à
    /// supprimer dans DevEye → Appareils.
    Uninstall {
        /// Ne pas demander confirmation.
        #[arg(long, short = 'y')]
        yes: bool,
        /// Effacer aussi la corbeille locale des partages CloudSync
        /// (`.deveye-trash`), qui contient vos fichiers supprimés.
        #[arg(long)]
        purge_shares: bool,
    },
}

#[derive(Subcommand)]
enum ServiceCmd {
    /// Install the autostart service. Per-user by default; `--system` needs root.
    Install {
        /// Install a system-wide service (boot, root) instead of a per-user one.
        #[arg(long)]
        system: bool,
        /// Explicit per-user install (the default; accepted for clarity).
        #[arg(long, conflicts_with = "system")]
        user: bool,
        /// Install and start the service without arming it for the next boot.
        #[arg(long)]
        no_autostart: bool,
        /// Config file to bake into the service definition. Le chemin de la
        /// machine **enrôlée** : `sudo` et `pkexec` remplacent `$HOME` par celui
        /// de root, si bien qu'une installation système qui le devine grave un
        /// fichier qui n'existe pas. L'agent qui demande l'élévation le connaît,
        /// lui, et le passe ici.
        #[arg(long)]
        config: Option<String>,
    },
    /// Arm the installed service: it starts again at the next boot (or login).
    Enable,
    /// Disarm the installed service: it keeps running, but not after a reboot.
    Disable,
    /// Remove the autostart service (user and/or system).
    Uninstall,
    /// Print the installed service scope and whether it starts at boot.
    Status,
}

#[derive(Subcommand)]
enum TrayCmd {
    /// Show the icon (what the desktop starts at login).
    #[command(hide = true)]
    Run,
    /// Show the icon again, now and at every login.
    Show,
    /// Hide the icon for this user; the agent keeps running.
    Hide,
}

fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .with_target(false)
        .init();

    let cli = Cli::parse();
    if let Some(name) = &cli.instance {
        std::env::set_var(instance::ENV, name);
    }
    let command = cli.command;
    // The icon owns the main thread, which macOS requires of any UI.
    if let Command::Tray {
        action: TrayCmd::Run,
    } = command
    {
        return tray::run();
    }
    tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .context("starting the runtime")?
        .block_on(dispatch(command))
}

async fn dispatch(command: Command) -> Result<()> {
    match command {
        Command::Link {
            code,
            options,
            autostart,
            moving,
        } => link::link(&code, &options, autostart, moving).await,
        Command::Run {
            once,
            interval,
            detach,
            managed,
            config,
            link,
        } => run(once, interval, detach, managed, config, link).await,
        Command::Policy {
            allow,
            deny,
            config,
        } => {
            if let Some(path) = config {
                instance::follow_config(Path::new(&path))?;
                std::env::set_var("DEVEYE_CONFIG", path);
            }
            policy_cmd::run(policy_cmd::Change { allow, deny })
        }
        Command::Stop => stop(),
        Command::Pause { duration } => pause_cmd(duration.as_deref()),
        Command::Resume => resume_cmd(),
        Command::Status => {
            status();
            Ok(())
        }
        Command::Service { action } => service_cmd(action),
        Command::Tray { action } => match action {
            TrayCmd::Run => tray::run(),
            TrayCmd::Show => tray::show(),
            TrayCmd::Hide => tray::hide(),
        },
        Command::Packages => {
            for m in packages::present() {
                let n = packages::is_managed(m.id)
                    .then(|| packages::pending(m.id))
                    .flatten()
                    .map(|c| c.to_string())
                    .unwrap_or_else(|| "?".into());
                println!(
                    "{:<16} {} MAJ{}",
                    m.id,
                    n,
                    if m.needs_root { " (root)" } else { "" }
                );
            }
            Ok(())
        }
        Command::Unlink => unlink(),
        Command::Uninstall { yes, purge_shares } => {
            uninstall::run(uninstall::Options { yes, purge_shares })
        }
    }
}

fn service_cmd(action: ServiceCmd) -> Result<()> {
    match action {
        ServiceCmd::Install {
            system,
            user: _,
            no_autostart,
            config,
        } => {
            if let Some(path) = &config {
                instance::follow_config(Path::new(path))?;
            }
            service::install(system, config.as_deref(), !no_autostart)?;
            // En ligne de commande, « installer » veut dire « et démarre-le » :
            // c'est le point d'entrée autonome. Le démarrage reste une étape
            // distincte pour le passage de relais interne (voir `service::install`).
            let started = service::start(system);
            let scope = if system { "système" } else { "utilisateur" };
            match started {
                Ok(()) => println!("✓ Service ({scope}) installé et démarré."),
                Err(e) => println!(
                    "✓ Service ({scope}) installé — démarrage différé : {e}\n  \
                     Il sera lancé au prochain démarrage de la machine."
                ),
            }
            Ok(())
        }
        ServiceCmd::Uninstall => {
            service::uninstall()?;
            println!("✓ Service désinstallé.");
            // The enrollment goes back to the account removing the system
            // service, where `service install --user` will look for it.
            if config::privileged() {
                match system_dir::release() {
                    Ok(Some(path)) => println!("✓ Enrollment handed back: {}", path.display()),
                    Ok(None) => {}
                    Err(e) => println!(
                        "The enrollment stays in {}: {e:#}",
                        system_dir::dir().display()
                    ),
                }
            }
            Ok(())
        }
        ServiceCmd::Enable => service_autostart(true),
        ServiceCmd::Disable => service_autostart(false),
        ServiceCmd::Status => {
            let scope = service::installed_scope();
            println!("Service: {}", scope.as_wire());
            println!(
                "Autostart: {}",
                if service::autostart_enabled(scope) {
                    "on"
                } else {
                    "off"
                }
            );
            Ok(())
        }
    }
}

fn service_autostart(on: bool) -> Result<()> {
    let scope = service::installed_scope();
    if scope == service::ServiceScope::None {
        anyhow::bail!("aucun service installé : « deveye-agent service install » d'abord");
    }
    service::set_autostart(scope == service::ServiceScope::System, on)?;
    println!(
        "✓ Démarrage automatique {}.",
        if on { "activé" } else { "désactivé" }
    );
    Ok(())
}

async fn run(
    once: bool,
    interval: u64,
    detach: bool,
    managed: bool,
    config_path: Option<String>,
    link: LinkOptions,
) -> Result<()> {
    // A `--config` points Config at a specific file (services bake an absolute
    // path so a system service finds the enrolled config). Set it before loading.
    if let Some(path) = config_path {
        instance::follow_config(Path::new(&path))?;
        std::env::set_var("DEVEYE_CONFIG", path);
    }
    // What this process starts (a detached run, the relaunch after an update)
    // acts for the same instance, even one only its config path names.
    if let Some(name) = instance::current() {
        std::env::set_var(instance::ENV, name);
    }
    // `--managed` (set by the service) or a `DEVEYE_MANAGED` env both mark us as supervised.
    let _ = MANAGED.set(managed || std::env::var_os("DEVEYE_MANAGED").is_some());

    // Sweep any binary a previous self-update left behind (Windows `.old`).
    update::cleanup_after_update();

    // Single-instance guard: duplicate instances share one device token and each
    // streams its own snapshots, so the server sees doubled data with no error
    // anywhere. `--once` stays allowed: a one-shot probe, throttled server-side.
    // Before enrolling: two agents enrolling at once would make two devices.
    if !once {
        if let Some(existing) = state::read_running() {
            anyhow::bail!(
                "un agent tourne déjà pour cet enrôlement (pid {}, utilisateur {}) ; \
                 arrêtez-le d'abord (`deveye-agent stop`, ou le service installé) avant d'en lancer un autre",
                existing.pid,
                existing.user
            );
        }
    }

    link::ensure_linked(&link, crate::managed()).await?;
    if config::privileged() {
        system_dir::secure_for_run(crate::managed())?;
    }
    let mut config = Config::load().context("loading config (run `link` first)")?;
    link::tighten(&mut config, &link)?;
    let transport = config.check_transport()?;
    let _ = POLICY.set(config.policy.clone());
    let _ = INSECURE_TRANSPORT.set(transport == config::Transport::PlaintextRemote);

    if detach {
        if once {
            anyhow::bail!("--once and --detach are mutually exclusive");
        }
        return spawn_detached(interval);
    }

    // PID file so `stop`/`status` find a foreground agent too, plus the runtime
    // state so `status` reports our facts even from another user's session.
    let _ = config::write_private(
        &Config::pid_path(),
        std::process::id().to_string().as_bytes(),
    );
    state::write_running();
    if !once {
        tokio::spawn(live_status::publish(config.server.clone()));
        // A supervised agent is an installed one: the icon comes with it,
        // including on machines installed before the icon existed.
        if crate::managed() {
            let scope = tray::autostart::Scope::for_privileged(report::is_privileged());
            if let Err(e) = tray::autostart::ensure_if_desktop(scope) {
                tracing::warn!(error = %e, "cannot register the tray icon at login");
            }
        }
    }

    let opts = RunOptions {
        once,
        interval: std::time::Duration::from_secs(interval.max(1)),
    };
    let result = runner::run(config, opts).await;
    let _ = fs::remove_file(Config::pid_path());
    state::clear();
    live_status::withdraw();
    result
}

/// Re-exec ourselves as a background `run`, logging to the config dir.
fn spawn_detached(interval: u64) -> Result<()> {
    let exe = std::env::current_exe().context("locating agent executable")?;
    let log_path = Config::log_path();
    let log = config::open_private(&log_path, true)
        .with_context(|| format!("creating {}", log_path.display()))?;
    let log_err = log.try_clone()?;

    let mut cmd = PCommand::new(exe);
    cmd.arg("run").args(["--interval", &interval.to_string()]);
    if let Ok(cfg) = std::env::var("DEVEYE_CONFIG") {
        cmd.env("DEVEYE_CONFIG", cfg);
    }
    cmd.stdin(Stdio::null())
        .stdout(Stdio::from(log))
        .stderr(Stdio::from(log_err));

    let child = cmd.spawn().context("spawning background agent")?;
    config::write_private(&Config::pid_path(), child.id().to_string().as_bytes())
        .context("writing PID file")?;
    println!(
        "✓ Agent started in background (pid {}).\n  Logs: {}\n  Stop: deveye-agent stop",
        child.id(),
        log_path.display()
    );
    Ok(())
}

fn stop() -> Result<()> {
    // A supervised agent killed by pid would be relaunched by its manager.
    let scope = service::installed_scope();
    let service_stopped = scope != service::ServiceScope::None;
    if service_stopped {
        service::stop(scope == service::ServiceScope::System)?;
        println!(
            "✓ Service ({}) stopped until the next boot or login.",
            scope.as_wire()
        );
    }
    // Killed, the agent cannot withdraw its status: the tray would show it
    // alive until the status goes stale.
    live_status::remove_own();
    let pid_path = Config::pid_path();
    let pid = match fs::read_to_string(&pid_path) {
        Ok(s) => s.trim().to_string(),
        Err(_) => {
            if !service_stopped {
                println!("No running agent (no PID file).");
            }
            return Ok(());
        }
    };
    if !process_alive(&pid) {
        if !service_stopped {
            println!("Agent not running (stale PID file removed).");
        }
        let _ = fs::remove_file(&pid_path);
        state::clear();
        return Ok(());
    }
    kill_process(&pid)?;
    let _ = fs::remove_file(&pid_path);
    state::clear();
    println!("✓ Agent stopped (pid {pid}).");
    Ok(())
}

/// Terminate a backgrounded agent by PID. Unix sends SIGTERM (`kill`); Windows
/// force-kills via `taskkill /F` (the agent installs no graceful-shutdown
/// handler, so it relies on the OS terminating it either way).
#[cfg(unix)]
pub(crate) fn kill_process(pid: &str) -> Result<()> {
    let status = PCommand::new("kill")
        .arg(pid)
        .status()
        .context("sending SIGTERM")?;
    if status.success() {
        Ok(())
    } else {
        anyhow::bail!("failed to stop agent (pid {pid})");
    }
}

#[cfg(windows)]
pub(crate) fn kill_process(pid: &str) -> Result<()> {
    let status = PCommand::new("taskkill")
        .args(["/PID", pid, "/F"])
        .status()
        .context("running taskkill")?;
    if status.success() {
        Ok(())
    } else {
        anyhow::bail!("failed to stop agent (pid {pid})");
    }
}

fn status() {
    if !Config::exists() {
        if system_service_only() {
            println!(
                "The agent runs as a system service, enrolled for root alone. Run: {}",
                system_dir::elevated("status")
            );
            return;
        }
        println!("Not enrolled. Run: deveye-agent link <code>");
        instances_section();
        return;
    }
    let c = match Config::load() {
        Ok(c) => c,
        Err(e) => {
            println!("Failed to read config: {e}");
            return;
        }
    };

    let scope = service::installed_scope().as_wire();
    let autostart = if scope == "none" {
        "no".to_string()
    } else {
        format!("yes ({scope})")
    };

    // Prefer the running agent's own recorded facts (the account it runs as, its
    // pid) over re-deriving them from this `status` process — they differ when the
    // agent runs elevated (root system service) and you ask from a user terminal.
    let running = state::read_running();
    let user = running
        .as_ref()
        .map(|s| s.user.clone())
        .unwrap_or_else(report::current_user);
    let running_text = match &running {
        Some(s) => format!("yes (pid {})", s.pid),
        // Fall back to the bare pid file (detach-handshake window).
        None => running_state(),
    };

    status_section("Device");
    status_row("Name", &c.name);
    status_row("Platform", identity::current_platform());
    status_row("Fingerprint", &c.fingerprint);
    status_row(
        "Device id",
        c.device_id.as_deref().unwrap_or("(not enrolled)"),
    );
    // What DevEye shows for this machine: the two must read the same.
    status_row(
        "Device key",
        &device_key::DeviceKey::load(&Config::device_key_path())
            .map(|key| key.fingerprint())
            .unwrap_or_else(|| "(none yet)".to_string()),
    );

    println!();
    status_section("Agent");
    status_row("Version", env!("DEVEYE_VERSION"));
    status_row("User", &user);
    status_row("Server", &c.server);
    status_row(
        "Enrolled",
        if c.device_token.is_some() {
            "yes"
        } else {
            "no"
        },
    );

    status_row(
        "Transport",
        match c.transport() {
            Ok(config::Transport::Tls) => "https",
            Ok(config::Transport::PlaintextLoopback) => "http (this machine only)",
            Ok(config::Transport::PlaintextRemote) => "http, UNENCRYPTED over the network",
            Err(_) => "invalid server URL",
        },
    );
    status_row(
        "Order key",
        if c.order_key.is_some() {
            "pinned"
        } else {
            "missing: signed orders are refused, re-link this machine"
        },
    );

    println!();
    status_section("Status");
    status_row("Running", &running_text);
    // A live process says nothing of its link: a refused agent runs for days.
    if let Some(live) = running.as_ref().and_then(|s| live_status::of_pid(s.pid)) {
        status_row(
            "Connection",
            &connection_text(live.conn, live_status::now_secs()),
        );
    }
    if let Some(pause) = pause::current() {
        status_row("Paused", &pause_text(&pause));
    }
    status_row("Autostart", &autostart);

    println!();
    status_section("Local policy");
    status_row("Allowed", &link::describe(&c.policy));
    instances_section();
}

/// Every enrollment of this account, when there is another than this one.
fn instances_section() {
    let current = instance::current();
    let mut seen: Vec<PathBuf> = Vec::new();
    let mut all: Vec<(Option<String>, PathBuf)> = Vec::new();
    for (name, path) in instance::roots()
        .iter()
        .flat_map(|r| instance::enrollments(r))
    {
        let key = path.canonicalize().unwrap_or_else(|_| path.clone());
        if !seen.contains(&key) {
            seen.push(key);
            all.push((name, path));
        }
    }
    if all.iter().all(|(name, _)| *name == current) {
        return;
    }
    println!();
    status_section("Instances");
    for (name, path) in &all {
        let server = Config::read(path)
            .map(|c| c.server)
            .unwrap_or_else(|e| format!("unreadable: {e:#}"));
        let this = if *name == current { " (this one)" } else { "" };
        status_row(
            name.as_deref().unwrap_or(instance::DEFAULT_LABEL),
            &format!("{server}{this}"),
        );
    }
    println!("Another one: deveye-agent --instance <name> status");
}

/// An ordinary account asking about an agent enrolled as a system service:
/// the enrollment is root's alone.
pub(crate) fn system_service_only() -> bool {
    !config::privileged() && system_dir::held()
}

/// The enrollment this process acts for must be reachable: a system service's
/// is root's alone.
fn require_enrollment(command: &str) -> Result<()> {
    if Config::exists() {
        return Ok(());
    }
    if system_service_only() {
        anyhow::bail!(
            "the agent runs as a system service, enrolled for root alone. Run: {}",
            system_dir::elevated(command)
        );
    }
    anyhow::bail!("not enrolled. Run: deveye-agent link <code>");
}

fn pause_cmd(duration: Option<&str>) -> Result<()> {
    let duration = duration.map(pause::parse_duration).transpose()?;
    require_enrollment(&match duration {
        Some(_) => format!("pause --for {}", duration_arg(duration)),
        None => "pause".to_string(),
    })?;
    let pause = pause::set(duration)?;
    println!("✓ Agent paused, {}.", pause_text(&pause));
    if state::read_running().is_none() {
        println!("  No agent is running: it starts paused.");
    }
    Ok(())
}

fn resume_cmd() -> Result<()> {
    require_enrollment("resume")?;
    if pause::clear() {
        println!("✓ Agent resumed: it monitors again within a few seconds.");
    } else {
        println!("The agent was not paused.");
    }
    Ok(())
}

/// `status` and `pause`: what the pause is, in a few words.
fn pause_text(pause: &pause::Pause) -> String {
    match pause.remaining(live_status::now_secs()) {
        Some(left) => format!("resumes in {}", pause::describe(left)),
        None => "until `deveye-agent resume`".to_string(),
    }
}

/// `status`: where the running agent stands with its server.
fn connection_text(conn: live_status::Conn, now: u64) -> String {
    use live_status::Conn;
    match conn {
        Conn::Connecting => "connecting…".to_string(),
        Conn::Connected => "connected".to_string(),
        Conn::PendingApproval => {
            "waiting for approval in DevEye (Appareils, Agent popup)".to_string()
        }
        Conn::Rejected => {
            "refused by the server: run `deveye-agent link` again on this machine".to_string()
        }
        Conn::Offline { retry_at } => match retry_at.checked_sub(now).filter(|&secs| secs > 0) {
            Some(secs) => format!(
                "offline, retrying in {}",
                pause::describe(std::time::Duration::from_secs(secs))
            ),
            None => "offline, retrying…".to_string(),
        },
        Conn::Paused { .. } => "paused, control session only".to_string(),
    }
}

/// The `--for` value as the user typed it, back from seconds.
fn duration_arg(duration: Option<std::time::Duration>) -> String {
    duration.map_or_else(String::new, |d| format!("{}s", d.as_secs()))
}

/// A `status` section header.
fn status_section(title: &str) {
    println!("=== {title} ===");
}

/// One left-aligned `label: value` row under a `status` section.
fn status_row(label: &str, value: &str) {
    println!("{:<13}{}", format!("{label}:"), value);
}

fn running_state() -> String {
    match fs::read_to_string(Config::pid_path()) {
        Ok(s) => {
            let pid = s.trim();
            if process_alive(pid) {
                format!("yes (pid {pid})")
            } else {
                "no".to_string()
            }
        }
        Err(_) => "no".to_string(),
    }
}

/// Whether a PID (as written in the pid file) is currently a live process.
/// Cross-user safe — see [`state::process_alive`].
fn process_alive(pid: &str) -> bool {
    pid.trim()
        .parse::<u32>()
        .map(state::process_alive)
        .unwrap_or(false)
}

fn unlink() -> Result<()> {
    if running_state().starts_with("yes") {
        let _ = stop();
    }
    let path = Config::path();
    if path.exists() {
        fs::remove_file(&path).with_context(|| format!("removing {}", path.display()))?;
        let _ = fs::remove_file(Config::pid_path());
        state::clear();
        if let Some(dir) = path.parent() {
            instance::remove_empty_dirs(dir);
        }
        println!("✓ Local enrollment removed. Delete the device in DevEye → Appareils too.");
    } else {
        println!("Nothing to remove (not enrolled).");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_instance_comes_before_or_after_the_command() {
        for args in [
            &["deveye-agent", "--instance", "nas", "status"][..],
            &["deveye-agent", "status", "--instance", "nas"][..],
        ] {
            let cli = Cli::try_parse_from(args).unwrap();
            assert_eq!(cli.instance.as_deref(), Some("nas"));
        }
        assert!(Cli::try_parse_from(["deveye-agent", "--instance", "../x", "status"]).is_err());
    }

    #[test]
    fn status_tells_a_running_agent_from_a_connected_one() {
        use live_status::Conn;
        let text = |conn| connection_text(conn, 100);
        assert_eq!(text(Conn::Connected), "connected");
        assert!(text(Conn::Rejected).contains("deveye-agent link"));
        assert!(text(Conn::PendingApproval).contains("approval"));
        assert_eq!(
            text(Conn::Offline { retry_at: 112 }),
            "offline, retrying in 12 s"
        );
        assert_eq!(text(Conn::Offline { retry_at: 100 }), "offline, retrying…");
        assert!(text(Conn::Paused { until: None }).starts_with("paused"));
    }

    #[test]
    fn the_link_code_can_come_from_the_environment() {
        std::env::set_var("DEVEYE_LINK_CODE", "ABCD-EFGH");
        let cli = Cli::try_parse_from(["deveye-agent", "link", "--autostart"]);
        std::env::remove_var("DEVEYE_LINK_CODE");
        match cli.unwrap().command {
            Command::Link {
                code, autostart, ..
            } => assert!(code == "ABCD-EFGH" && autostart),
            _ => panic!("not a link"),
        }
    }
}

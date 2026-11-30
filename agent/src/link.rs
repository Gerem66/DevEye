//! Linking this machine to a DevEye workspace: the `link` command, and the
//! enrollment `run` performs by itself when it finds `DEVEYE_LINK_CODE` in its
//! environment (cloud-init, Ansible, a container).

use std::time::Duration;

use anyhow::{bail, Result};
use clap::builder::BoolishValueParser;
use clap::Args;
use tracing::{info, warn};

use crate::config::{self, Config, PolicyKey, DEFAULT_SERVER};
use crate::enroll::{self, EnrollError};
use crate::identity;
use crate::service::{self, ServiceScope};

/// How this machine links. Shared by `link` and by `run`, which enrolls by
/// itself from `DEVEYE_LINK_CODE` when the machine is not linked yet.
#[derive(Args, Debug, Clone, Default)]
pub struct LinkOptions {
    #[arg(
        long,
        env = "DEVEYE_SERVER",
        help = format!("DevEye server base URL [default: the saved one, else {DEFAULT_SERVER}]")
    )]
    pub server: Option<String>,
    /// Device name (defaults to the hostname).
    #[arg(long, env = "DEVEYE_NAME")]
    pub name: Option<String>,
    /// Allow these kinds of orders on this machine (comma-separated, or
    /// `all`). Without it the machine is only monitored. Read when linking,
    /// never by an agent already linked: `deveye-agent policy --allow` then.
    #[arg(long, env = "DEVEYE_ALLOW", value_enum, value_delimiter = ',')]
    pub allow: Vec<PolicyKey>,
    /// Refuse these kinds of orders on this machine, whatever `--allow` says
    /// (comma-separated). An agent already linked adds them at every start:
    /// `deveye-agent policy --allow` gives them back.
    #[arg(long, env = "DEVEYE_DENY", value_enum, value_delimiter = ',')]
    pub deny: Vec<PolicyKey>,
    /// Identify this machine by a random id instead of its machine-id, for
    /// clones of one image, which share it. Acts only when enrolling.
    #[arg(long, env = "DEVEYE_SHUFFLE_ID", value_parser = BoolishValueParser::new())]
    pub shuffle_id: bool,
    /// Accept a plain http:// server that is not this machine. The device
    /// token and everything the server orders (a shell included) then travel
    /// in clear: only for a network you fully trust.
    #[arg(long)]
    pub insecure_plaintext: bool,
}

/// The server a link talks to: the one named, else the one this machine
/// already links to, else the build's default.
fn resolve_server(named: Option<&str>, saved: Option<&str>) -> (String, bool) {
    let pick = |s: Option<&str>| {
        s.map(|s| s.trim().trim_end_matches('/').to_string())
            .filter(|s| !s.is_empty())
    };
    match pick(named).or_else(|| pick(saved)) {
        Some(server) => (server, false),
        None => (DEFAULT_SERVER.to_string(), true),
    }
}

/// The config a link writes: what this machine already had (its identity, its
/// policy, its accepted sync roots), with what the options change. `--allow`
/// adds to the policy, `--deny` takes from it and wins. `moving`: `link
/// --move`, another server may replace the one this machine is linked to.
pub fn prepare(options: &LinkOptions, moving: bool) -> Result<Config> {
    let existing = if Config::exists() {
        Some(Config::load()?)
    } else {
        None
    };
    let (server, is_default) = resolve_server(
        options.server.as_deref(),
        existing.as_ref().map(|c| c.server.as_str()),
    );
    if let Some(current) = other_server(existing.as_ref(), &server) {
        if !moving {
            bail!(refusal(current, &server));
        }
        println!(
            "Moving this machine from {current} to {server}. If that is another server, the \
             device stays listed there: delete it in its Appareils."
        );
    }
    if is_default {
        println!("Server: {server} (default; --server names another)");
    }
    let mut config = match existing {
        Some(mut c) => {
            c.server = server;
            if let Some(name) = &options.name {
                c.name = name.clone();
            }
            c
        }
        None => Config {
            server,
            name: options.name.clone().unwrap_or_else(identity::hostname),
            fingerprint: identity::machine_fingerprint(),
            device_id: None,
            device_token: None,
            order_key: None,
            allow_plaintext: false,
            sync_roots: Vec::new(),
            tunnel_targets: Vec::new(),
            policy: config::Policy::default(),
        },
    };
    if options.shuffle_id && !identity::is_random(&config.fingerprint) {
        if config.device_id.is_some() {
            println!(
                "This machine now links under a random id: its previous record stays in \
                 DevEye (Appareils), delete it there."
            );
        }
        config.fingerprint = identity::random_fingerprint();
    }
    config.policy.allow(&options.allow);
    config.policy.deny(&options.deny);
    config.allow_plaintext = options.insecure_plaintext;
    Ok(config)
}

/// The server this machine is linked to, when it is not `server`: a link there
/// would replace the token, and that server would lose the machine without a
/// word. The address is all the agent can compare before the link.
fn other_server<'a>(existing: Option<&'a Config>, server: &str) -> Option<&'a str> {
    let linked = existing.filter(|c| c.device_token.is_some())?;
    let current = linked.server.trim_end_matches('/');
    (!current.eq_ignore_ascii_case(server)).then_some(current)
}

/// A link to another server takes `--move`, or an instance of its own.
/// `unlink` would also delete the local settings a move keeps.
fn refusal(current: &str, server: &str) -> String {
    let instance: String = crate::instance::args()
        .iter()
        .map(|arg| format!(" {arg}"))
        .collect();
    format!(
        "this machine is linked to {current} already, and linking it to {server} would cut it \
         off from there. To move it (or if this is the same server at a new address), add \
         --move, which keeps its identity and local settings: \
         `deveye-agent{instance} link <code> --server {server} --move`. To link it to both, \
         name an instance for the new one: \
         `deveye-agent --instance <name> link <code> --server {server}`"
    )
}

/// `deveye-agent link`.
pub async fn link(code: &str, options: &LinkOptions, autostart: bool, moving: bool) -> Result<()> {
    // Relinking the same machine replaces its token: the system service would
    // be cut off without a word.
    if crate::system_service_only() {
        bail!(
            "a system service holds this machine's enrollment ({}): linking from this account would \
             replace its token and cut it off. Link it with {}, or remove it first with {}",
            crate::system_dir::dir().display(),
            crate::system_dir::elevated("link <code>"),
            crate::system_dir::elevated("service uninstall")
        );
    }
    let mut config = prepare(options, moving)?;
    // Before the link code leaves this machine: enrollment is the exchange that
    // mints the token.
    config.check_transport()?;
    let system = crate::report::is_privileged();
    // A use of the code must not go to a machine that cannot keep the agent running.
    if autostart {
        service::preflight(system)?;
    }

    let status = enroll::enroll(&mut config, code).await?;
    let id = config.device_id.as_deref().unwrap_or("?");
    info!(device_id = id, %status, "Device enrolled");
    if status == "active" {
        println!("✓ Enrolled as \"{}\" (id {}) and active.", config.name, id);
    } else {
        println!(
            "✓ Re-linked as \"{}\" (id {}): this machine was already known to the workspace.\n  Approve it in DevEye (Appareils, Agent popup); the agent waits until then.",
            config.name, id
        );
    }
    println!(
        "  Remote control allowed: {}. `deveye-agent policy` changes it.",
        describe(&config.policy)
    );
    if let Some(key) = crate::device_key::DeviceKey::load(&Config::device_key_path()) {
        println!(
            "  Device key: {}. DevEye shows it on this machine's Agent tab: compare the two.",
            key.fingerprint()
        );
    }

    if autostart {
        return start_service(system);
    }
    println!(
        "  Start the agent:\n    deveye-agent run            # foreground\n    deveye-agent run --detach   # background\n  If it is already running, restart it: it still holds the old token."
    );
    Ok(())
}

/// What `[policy]` allows, in a few words.
pub fn describe(policy: &config::Policy) -> String {
    let allowed = policy.allowed();
    if allowed.is_empty() {
        return "none (monitoring only)".to_string();
    }
    if allowed.len() == PolicyKey::SWITCHES.len() {
        return "everything".to_string();
    }
    let names: Vec<&str> = allowed.iter().map(|k| k.label()).collect();
    names.join(", ")
}

/// `link --autostart`: the service, installed for the config just written,
/// replaces whatever agent still runs on the old token.
fn start_service(system: bool) -> Result<()> {
    let path = Config::path().to_string_lossy().into_owned();
    if let Err(e) = service::install(system, Some(&path), true) {
        // Linux per-user: the unit is in place, only the start at boot, before
        // any login, is missing (linger).
        if service::installed_scope() == ServiceScope::None {
            return Err(e);
        }
        println!("  ! {e:#}");
    }
    if let Some(running) = crate::state::read_running() {
        crate::kill_process(&running.pid.to_string())?;
    }
    service::start(system)?;
    let scope = if system { "system" } else { "per-user" };
    println!("✓ Autostart ({scope}) installed and started.");
    crate::tray::start_after_link(system);
    Ok(())
}

/// Linked already: holds a token, even one the server has since revoked. Only
/// a new `link` brings a revoked device back, never the environment.
fn is_linked() -> bool {
    Config::load().is_ok_and(|c| c.device_token.is_some())
}

/// `run` on a machine not linked yet: enroll from `DEVEYE_LINK_CODE`. Under a
/// service manager, a failure never ends the process (it would be relaunched
/// at once, and hammer the server): it waits, as long as the failure says.
pub async fn ensure_linked(options: &LinkOptions, managed: bool) -> Result<()> {
    // A config that does not parse says why, rather than "not linked".
    if Config::exists() && Config::load()?.device_token.is_some() {
        return Ok(());
    }
    let Some(code) = std::env::var("DEVEYE_LINK_CODE")
        .ok()
        .filter(|c| !c.trim().is_empty())
    else {
        if crate::system_service_only() {
            bail!(
                "this machine's enrollment belongs to the system service ({}), out of this \
                 account's reach: restart it with {}",
                crate::system_dir::dir().display(),
                crate::system_dir::elevated("service install --system")
            );
        }
        bail!("not linked: run `deveye-agent link <code>`, or set DEVEYE_LINK_CODE");
    };

    let mut config = prepare(options, false)?;
    config.check_transport()?;
    let mut transient_failures = 0u32;
    loop {
        let error = match enroll::enroll(&mut config, &code).await {
            Ok(status) => {
                info!(%status, device_id = config.device_id.as_deref().unwrap_or("?"), "enrolled from DEVEYE_LINK_CODE");
                return Ok(());
            }
            Err(e) if !managed => return Err(e.into()),
            Err(e) => e,
        };
        warn!(error = %error, "enrollment from DEVEYE_LINK_CODE failed");
        match retry_delay(&error, transient_failures) {
            Some(delay) => {
                if matches!(error, EnrollError::Transient(_)) {
                    transient_failures += 1;
                }
                tokio::time::sleep(delay).await;
            }
            // The code will never pass: only a `link` made by hand can help.
            None => loop {
                tokio::time::sleep(Duration::from_secs(30)).await;
                if is_linked() {
                    return Ok(());
                }
            },
        }
    }
}

/// How long to wait before trying the code again; `None`: never again.
fn retry_delay(error: &EnrollError, transient_failures: u32) -> Option<Duration> {
    use crate::runner::jittered;
    let minutes = |m: u64| Duration::from_secs(m * 60);
    match error {
        EnrollError::Invalid(_) | EnrollError::Conflict(_) => None,
        EnrollError::Quota(_) => Some(jittered(minutes(15), minutes(60))),
        EnrollError::RateLimited(Some(delay)) => {
            Some((*delay).clamp(Duration::from_secs(5), minutes(60)))
        }
        EnrollError::RateLimited(None) => Some(jittered(minutes(5), minutes(15))),
        EnrollError::Transient(_) => {
            let ceiling = Duration::from_secs(5 << transient_failures.min(6)).min(minutes(5));
            Some(jittered(Duration::from_secs(5), ceiling))
        }
    }
}

/// What `--deny` and `DEVEYE_DENY` ask of an agent already linked: more
/// refusals, saved before the agent reads its policy. Never fewer: `--allow`
/// is not read here.
pub fn tighten(config: &mut Config, options: &LinkOptions) -> Result<()> {
    if let Some(server) = options.server.as_deref() {
        let (named, _) = resolve_server(Some(server), None);
        if named != config.server.trim_end_matches('/') {
            warn!(named = %named, linked = %config.server, "DEVEYE_SERVER ignored: this machine is linked to another server");
        }
    }
    if config.policy.deny(&options.deny) {
        config.save()?;
        info!(policy = %describe(&config.policy), "local policy tightened");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use clap::Parser;

    #[derive(Parser)]
    struct Cli {
        #[command(flatten)]
        options: LinkOptions,
    }

    /// The options read the process environment: tests that parse them take turns.
    static ENV: std::sync::Mutex<()> = std::sync::Mutex::new(());

    #[test]
    fn the_named_server_wins_then_the_saved_one_then_the_default() {
        assert_eq!(
            resolve_server(Some("https://a.test/"), Some("https://b.test")),
            ("https://a.test".to_string(), false)
        );
        assert_eq!(
            resolve_server(None, Some("https://b.test")),
            ("https://b.test".to_string(), false)
        );
        assert_eq!(
            resolve_server(Some("  "), None),
            (DEFAULT_SERVER.to_string(), true)
        );
    }

    #[test]
    fn switches_parse_as_lists_and_all_names_every_one() {
        let _env = ENV.lock().unwrap();
        let cli = Cli::parse_from([
            "x",
            "--allow",
            "terminal,terminal-root",
            "--allow",
            "files-read",
            "--deny",
            "power",
        ]);
        assert_eq!(
            cli.options.allow,
            vec![
                PolicyKey::Terminal,
                PolicyKey::TerminalRoot,
                PolicyKey::FilesRead
            ]
        );
        assert_eq!(cli.options.deny, vec![PolicyKey::Power]);
        let cli = Cli::parse_from(["x", "--allow", "all"]);
        let mut policy = config::Policy::default();
        policy.allow(&cli.options.allow);
        assert_eq!(policy.allowed(), PolicyKey::SWITCHES.to_vec());
        assert!(Cli::try_parse_from(["x", "--allow", "everything"]).is_err());
        assert!(Cli::try_parse_from(["x", "--monitor-only"]).is_err());
    }

    #[test]
    fn a_link_without_options_leaves_the_machine_monitored_only() {
        let _env = ENV.lock().unwrap();
        let options = Cli::parse_from(["x"]).options;
        let mut policy = config::Policy::default();
        policy.allow(&options.allow);
        policy.deny(&options.deny);
        assert!(policy.allowed().is_empty());
        assert_eq!(describe(&policy), "none (monitoring only)");
    }

    #[test]
    fn the_environment_takes_boolish_values() {
        let _env = ENV.lock().unwrap();
        std::env::set_var("DEVEYE_SHUFFLE_ID", "1");
        std::env::set_var("DEVEYE_ALLOW", "files-read,docker");
        std::env::set_var("DEVEYE_DENY", "terminal,sync");
        let cli = Cli::try_parse_from(["x"]);
        std::env::remove_var("DEVEYE_SHUFFLE_ID");
        std::env::remove_var("DEVEYE_ALLOW");
        std::env::remove_var("DEVEYE_DENY");
        let options = cli.unwrap().options;
        assert!(options.shuffle_id);
        assert_eq!(options.allow, vec![PolicyKey::FilesRead, PolicyKey::Docker]);
        assert_eq!(options.deny, vec![PolicyKey::Terminal, PolicyKey::Sync]);
    }

    #[test]
    fn a_denial_wins_over_what_the_same_link_allows() {
        let options = LinkOptions {
            allow: vec![PolicyKey::All],
            deny: vec![PolicyKey::Terminal, PolicyKey::TerminalRoot],
            ..Default::default()
        };
        let mut policy = config::Policy::default();
        policy.allow(&options.allow);
        policy.deny(&options.deny);
        assert!(!policy.allows(PolicyKey::Terminal) && !policy.allows(PolicyKey::TerminalRoot));
        assert_eq!(policy.allowed().len(), PolicyKey::SWITCHES.len() - 2);
    }

    #[test]
    fn an_agent_already_linked_never_reads_allow() {
        let mut config = Config {
            server: "https://app.deveye.fr".into(),
            name: "n".into(),
            fingerprint: "f".into(),
            device_id: None,
            device_token: Some("t".into()),
            order_key: None,
            allow_plaintext: false,
            sync_roots: Vec::new(),
            tunnel_targets: Vec::new(),
            policy: config::Policy::default(),
        };
        let options = LinkOptions {
            allow: vec![PolicyKey::All],
            ..Default::default()
        };
        tighten(&mut config, &options).unwrap();
        assert!(config.policy.allowed().is_empty());
    }

    #[test]
    fn a_link_to_another_server_takes_a_move_or_an_instance() {
        let linked = |token: Option<&str>| Config {
            server: "https://app.deveye.fr/".into(),
            name: "n".into(),
            fingerprint: "f".into(),
            device_id: None,
            device_token: token.map(str::to_string),
            order_key: None,
            allow_plaintext: false,
            sync_roots: Vec::new(),
            tunnel_targets: Vec::new(),
            policy: config::Policy::default(),
        };
        assert_eq!(other_server(None, "https://nas.lan"), None);
        assert_eq!(other_server(Some(&linked(None)), "https://nas.lan"), None);
        let enrolled = linked(Some("t"));
        assert_eq!(other_server(Some(&enrolled), "https://APP.deveye.fr"), None);
        let current = other_server(Some(&enrolled), "https://nas.lan");
        assert_eq!(current, Some("https://app.deveye.fr"));
        let why = refusal(current.unwrap(), "https://nas.lan");
        assert!(
            why.contains("--move") && why.contains("--instance <name>"),
            "{why}"
        );
    }

    #[test]
    fn transient_failures_back_off_and_dead_codes_stop() {
        assert!(retry_delay(&EnrollError::Invalid("x".into()), 0).is_none());
        assert!(retry_delay(&EnrollError::Conflict("x".into()), 0).is_none());
        let late = retry_delay(&EnrollError::Transient(anyhow::anyhow!("x")), 10).unwrap();
        assert!(late <= Duration::from_secs(300));
        let told = retry_delay(&EnrollError::RateLimited(Some(Duration::from_secs(1))), 0);
        assert_eq!(told, Some(Duration::from_secs(5)));
    }
}

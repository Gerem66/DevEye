//! Wire types shared with the DevEye server.
//!
//! These mirror `@deveye/types` (`protocol/agent.ts`, `domain/metrics.ts`
//! and the HTTP enrollment contract). Field names use the server's camelCase.

use serde::{Deserialize, Serialize};

/// A point-in-time metric sample. `timestamp` is unix milliseconds.
#[derive(Debug, Clone, Serialize)]
pub struct MetricSnapshot {
    pub timestamp: i64,
    #[serde(rename = "cpuPercent")]
    pub cpu_percent: f64,
    #[serde(rename = "memUsedBytes")]
    pub mem_used_bytes: u64,
    #[serde(rename = "memTotalBytes")]
    pub mem_total_bytes: u64,
    #[serde(rename = "diskUsedBytes")]
    pub disk_used_bytes: u64,
    #[serde(rename = "diskTotalBytes")]
    pub disk_total_bytes: u64,
    #[serde(rename = "netRxBytes")]
    pub net_rx_bytes: u64,
    #[serde(rename = "netTxBytes")]
    pub net_tx_bytes: u64,
    #[serde(rename = "usersCount")]
    pub users_count: u32,
    #[serde(rename = "loadAvg1")]
    pub load_avg_1: Option<f64>,
    #[serde(rename = "cpuTempC")]
    pub cpu_temp_c: Option<f64>,
    #[serde(rename = "uptimeSeconds")]
    pub uptime_seconds: Option<u64>,
    #[serde(rename = "processCount")]
    pub process_count: Option<u32>,
    #[serde(rename = "activeConnections")]
    pub active_connections: Option<u32>,
    #[serde(rename = "gpuPercent")]
    pub gpu_percent: Option<f64>,
    /// Cumulative disk bytes read, summed over every process. `None` when the
    /// platform doesn't expose per-process I/O or we lack the privileges.
    #[serde(rename = "diskReadBytes")]
    pub disk_read_bytes: Option<u64>,
    #[serde(rename = "diskWriteBytes")]
    pub disk_write_bytes: Option<u64>,
    /// Battery charge (%); None when the machine has no battery.
    #[serde(rename = "batteryPercent")]
    pub battery_percent: Option<f64>,
    /// Whether the battery is charging / on AC; None when unknown.
    #[serde(rename = "batteryCharging")]
    pub battery_charging: Option<bool>,
    /// Programs running at this instant, heaviest first. `None` when capture is
    /// `off`, or when the detail was trimmed off an old queued snapshot (graphs
    /// keep full fidelity, process detail is bounded — see `runner::push_bounded`).
    pub processes: Option<Vec<ProcessInfo>>,
    /// Capture mode in effect when `processes` was taken, so history stays
    /// labelled correctly even after the setting later changes. `None` with
    /// `processes`.
    #[serde(rename = "processKind")]
    pub process_kind: Option<&'static str>,
}

/// Latest-known health/security report (sent on connect, then periodically).
/// Mirrors `@deveye/types` `domain/report.ts`. Security fields are nullable:
/// collectors are best-effort and may be unavailable on a given platform.
#[derive(Debug, Clone, Serialize)]
pub struct DeviceReport {
    #[serde(rename = "collectedAt")]
    pub collected_at: i64,
    pub os: OsInfo,
    pub security: Security,
    pub disks: Vec<ReportDisk>,
    /// How the agent itself runs (privilege level + account). Lets the UI explain
    /// why some best-effort probes are limited (e.g. not running as root).
    pub agent: AgentInfo,
    /// Listening sockets (TCP, plus UDP on Linux).
    #[serde(rename = "openPorts")]
    pub open_ports: Vec<OpenPort>,
    /// Established TCP connections (the detail behind the `activeConnections` metric).
    pub connections: Vec<TcpConnection>,
    /// Static hardware inventory (CPU, RAM, GPU, network, bluetooth).
    pub hardware: DeviceHardware,
}

/// One established TCP connection: the local and remote socket. `activeConnections`
/// in the metric stream is just the count of these.
#[derive(Debug, Clone, Serialize)]
pub struct TcpConnection {
    #[serde(rename = "localAddress")]
    pub local_address: String,
    #[serde(rename = "localPort")]
    pub local_port: u16,
    #[serde(rename = "remoteAddress")]
    pub remote_address: String,
    #[serde(rename = "remotePort")]
    pub remote_port: u16,
}

/// Static hardware inventory of the host. Every list is best-effort and may be
/// empty; `bluetooth` is `None` when no adapter was detected.
#[derive(Debug, Clone, Serialize)]
pub struct DeviceHardware {
    pub cpu: CpuInfo,
    #[serde(rename = "memoryTotalBytes")]
    pub memory_total_bytes: u64,
    pub gpus: Vec<String>,
    pub network: Vec<NetInterface>,
    pub bluetooth: Option<String>,
}

/// Processor identity (best-effort, from `sysinfo`).
#[derive(Debug, Clone, Serialize)]
pub struct CpuInfo {
    /// Brand string, e.g. "Apple M1 Pro" / "Intel(R) Core(TM) i7-1185G7".
    pub model: String,
    /// Vendor id (`GenuineIntel`, `AuthenticAMD`, …); None when unknown.
    pub vendor: Option<String>,
    /// Physical cores; None when the OS can't report them.
    #[serde(rename = "physicalCores")]
    pub physical_cores: Option<u32>,
    /// Logical cores (threads).
    #[serde(rename = "logicalCores")]
    pub logical_cores: u32,
    /// Nominal/base frequency in MHz; None when unknown.
    #[serde(rename = "frequencyMhz")]
    pub frequency_mhz: Option<u64>,
}

/// One network interface: name + hardware address + an inferred class.
#[derive(Debug, Clone, Serialize)]
pub struct NetInterface {
    pub name: String,
    /// One of: wifi, ethernet, bluetooth, loopback, virtual, other.
    pub kind: &'static str,
    pub mac: Option<String>,
    /// IP addresses assigned to the interface, so the ports view can attribute a
    /// bind address to the interface it belongs to. Empty when unknown.
    pub addresses: Vec<String>,
}

/// The agent's own runtime identity, used by the UI to flag privilege-gated gaps.
#[derive(Debug, Clone, Serialize)]
pub struct AgentInfo {
    /// `true` when running as root (Unix euid 0) / elevated (Windows).
    pub privileged: bool,
    /// The OS account the agent runs as (e.g. `root`, `deploy`).
    pub user: String,
    /// Installed persistence scope: `none` | `user` | `system`.
    #[serde(rename = "serviceScope")]
    pub service_scope: &'static str,
    /// The installed service is armed for the next boot (or login). `false`
    /// without a service.
    pub autostart: bool,
    /// `true` when launched under a service manager (so a self-update just exits).
    pub managed: bool,
    /// Ce que cet agent sait relever, déclaré par lui-même : distingue « la
    /// sonde a échoué » d'« un agent trop ancien pour l'avoir », deux `null`
    /// que l'interface ne doit pas afficher pareil. La version ne peut pas
    /// servir : `0.0.0` sur une construction locale.
    pub probes: Vec<&'static str>,
    /// What this machine's operator lets the server order (`[policy]` in
    /// `agent.toml`), so the UI greys out what would be refused here.
    pub policy: AgentPolicy,
    /// Plain http/ws to a remote server, opted in locally.
    #[serde(rename = "insecureTransport")]
    pub insecure_transport: bool,
}

/// The local policy as the device report carries it (mirrors @deveye/types
/// `agentPolicySchema`). `false` = the agent refuses that kind of order.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentPolicy {
    pub terminal: bool,
    pub terminal_root: bool,
    pub files_read: bool,
    pub files_write: bool,
    pub power: bool,
    pub pkg_upgrade: bool,
    pub service_elevate: bool,
    pub destroy: bool,
    pub docker: bool,
    pub docker_deploy: bool,
    pub sync: bool,
    pub tunnel: bool,
}

/// One update tool present on the host (mirrors @deveye/types
/// `packageManagerSchema`). Its pending count travels on its own (`PkgCount`).
#[derive(Debug, Clone, Serialize)]
pub struct PackageManagerInfo {
    pub id: &'static str,
    #[serde(rename = "needsRoot")]
    pub needs_root: bool,
    #[serde(rename = "rebootRequired")]
    pub reboot_required: bool,
}

/// One installed system package (mirrors @deveye/types `installedPackageSchema`).
/// `source` is the Debian source package, the name its advisories use.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct InstalledPackage {
    pub name: String,
    pub version: String,
    pub arch: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
}

/// The host's installed packages, for the CVE watch (mirrors @deveye/types
/// `packageInventorySchema`). `manager` is `None` when no supported database
/// was found, and `error` says why.
#[derive(Debug, Clone, Serialize)]
pub struct PackageInventory {
    #[serde(rename = "distroId")]
    pub distro_id: Option<String>,
    #[serde(rename = "distroVersion")]
    pub distro_version: Option<String>,
    pub manager: Option<&'static str>,
    pub packages: Vec<InstalledPackage>,
    pub error: Option<String>,
}

/// Container inventory and management (mirrors @deveye/types `domain/deviceDocker.ts`).
/// `engine` is `docker` or `podman`: a host can run both, so every object says
/// which one it came from.
#[derive(Debug, Clone, Serialize)]
pub struct DockerEngineStatus {
    pub engine: String,
    /// False when the binary exists but its daemon refused: the UI must say so
    /// rather than show an empty host.
    pub reachable: bool,
    pub version: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DockerContainer {
    pub engine: String,
    pub id: String,
    pub name: String,
    pub image: String,
    pub state: String,
    pub status: String,
    pub ports: String,
    #[serde(rename = "createdAt")]
    pub created_at: String,
    /// Compose labels, when compose created the container. `recreate` needs
    /// them: nothing else rebuilds a run configuration faithfully.
    #[serde(rename = "composeProject")]
    pub compose_project: Option<String>,
    #[serde(rename = "composeService")]
    pub compose_service: Option<String>,
    #[serde(rename = "composeWorkingDir")]
    pub compose_working_dir: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DockerImage {
    pub engine: String,
    pub id: String,
    pub reference: String,
    pub size: String,
    #[serde(rename = "createdAt")]
    pub created_at: String,
    pub dangling: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct DockerVolume {
    pub engine: String,
    pub name: String,
    pub driver: String,
    pub mountpoint: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct DockerNetwork {
    pub engine: String,
    pub id: String,
    pub name: String,
    pub driver: String,
    pub scope: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct DockerInventory {
    pub engines: Vec<DockerEngineStatus>,
    pub containers: Vec<DockerContainer>,
    pub images: Vec<DockerImage>,
    pub volumes: Vec<DockerVolume>,
    pub networks: Vec<DockerNetwork>,
}

/// Live resource use of one running container. Every field is nullable: the
/// engines print `--` for what they cannot measure.
#[derive(Debug, Clone, Serialize)]
pub struct DockerStat {
    pub engine: String,
    pub id: String,
    #[serde(rename = "cpuPercent")]
    pub cpu_percent: Option<f64>,
    #[serde(rename = "memUsedBytes")]
    pub mem_used_bytes: Option<u64>,
    #[serde(rename = "memLimitBytes")]
    pub mem_limit_bytes: Option<u64>,
    #[serde(rename = "memPercent")]
    pub mem_percent: Option<f64>,
    #[serde(rename = "netRxBytes")]
    pub net_rx_bytes: Option<u64>,
    #[serde(rename = "netTxBytes")]
    pub net_tx_bytes: Option<u64>,
    #[serde(rename = "blockReadBytes")]
    pub block_read_bytes: Option<u64>,
    #[serde(rename = "blockWriteBytes")]
    pub block_write_bytes: Option<u64>,
    pub pids: Option<u64>,
}

/// One listening socket. `address` is the bind address (e.g. `0.0.0.0`, `::`,
/// `127.0.0.1`) so the UI can tell world-exposed ports from loopback-only ones
/// and group them per interface. One entry per bind address: a dual-stack
/// service legitimately yields two (`0.0.0.0:22` and `:::22`), which the UI
/// merges into one bubble.
#[derive(Debug, Clone, Serialize)]
pub struct OpenPort {
    pub proto: &'static str,
    pub port: u16,
    pub address: String,
    /// IPv6 scope id — the interface a link-local socket is bound to
    /// (`fe80::1%eth0`). `None` for a plain address.
    pub zone: Option<String>,
    /// Owning process; `None` when the mapping needs privileges we don't have.
    pub pid: Option<u32>,
    pub process: Option<String>,
}

/// One mounted disk/volume (per-disk breakdown for multi-disk machines).
#[derive(Debug, Clone, Serialize)]
pub struct ReportDisk {
    pub mount: String,
    #[serde(rename = "usedBytes")]
    pub used_bytes: u64,
    #[serde(rename = "totalBytes")]
    pub total_bytes: u64,
}

/// One queryable log source on the host (mirrors @deveye/types `deviceLogSourceSchema`).
#[derive(Debug, Clone, Serialize)]
pub struct LogSource {
    /// Opaque token the agent resolves back to a reader (`journald`, `docker:<id>`,
    /// `file:<path>`, `oslog`, `eventlog:<channel>`).
    pub id: String,
    /// One of: journald, docker, syslog, oslog, eventlog.
    pub kind: &'static str,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub running: Option<bool>,
}

/// One normalised log line (mirrors @deveye/types `deviceLogLineSchema`). `ts` is
/// unix milliseconds; both `ts` and `level` are nullable (sent as `null`).
#[derive(Debug, Clone, Serialize)]
pub struct LogLine {
    pub ts: Option<i64>,
    pub level: Option<&'static str>,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
}

/// Which end of the log a query's `offset` counts from (mirrors
/// `deviceLogAnchorSchema`). `Oldest` is how the viewer reaches a log's very first
/// lines without paging through everything newer.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LogAnchor {
    #[default]
    Newest,
    Oldest,
}

/// Advanced log-query filter as the server sends it (mirrors `deviceLogFilterSchema`).
#[derive(Debug, Default, Clone, Deserialize)]
pub struct LogFilter {
    #[serde(default)]
    pub search: Option<String>,
    #[serde(default)]
    pub regex: Option<bool>,
    #[serde(rename = "levelMin", default)]
    pub level_min: Option<String>,
    #[serde(default)]
    pub unit: Option<String>,
    /// Window start, unix epoch seconds.
    #[serde(default)]
    pub since: Option<i64>,
    /// Window end, unix epoch seconds.
    #[serde(default)]
    pub until: Option<i64>,
}

/// One directory entry (mirrors @deveye/types `fileEntrySchema`). `size` is the
/// entry's own size; recursive sizes come from the separate usage analysis.
#[derive(Debug, Clone, Serialize)]
pub struct FileEntry {
    pub name: String,
    /// One of: file, dir, symlink, other.
    pub kind: &'static str,
    pub size: u64,
    /// Last-modified, unix milliseconds (null when unavailable).
    pub mtime: Option<i64>,
    /// Unix permission bits for display; null on platforms without them.
    pub mode: Option<u32>,
    #[serde(rename = "symlinkTarget", skip_serializing_if = "Option::is_none")]
    pub symlink_target: Option<String>,
}

/// A directory listing (mirrors `fileListingSchema`).
#[derive(Debug, Clone, Serialize)]
pub struct FileListing {
    pub path: String,
    pub parent: Option<String>,
    pub entries: Vec<FileEntry>,
}

/// One child's recursive size (mirrors `fileUsageEntrySchema`).
#[derive(Debug, Clone, Serialize)]
pub struct FileUsageEntry {
    pub name: String,
    pub kind: &'static str,
    #[serde(rename = "totalSize")]
    pub total_size: u64,
    pub partial: bool,
}

/// One search hit (mirrors `fileMatchSchema`).
#[derive(Debug, Clone, Serialize)]
pub struct FileMatch {
    pub path: String,
    pub name: String,
    pub kind: &'static str,
    pub size: u64,
    pub mtime: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preview: Option<String>,
}

/// Advanced file-search filter as the server sends it (mirrors `fileSearchFilterSchema`).
#[derive(Debug, Default, Clone, Deserialize)]
pub struct FileSearchFilter {
    #[serde(default)]
    pub query: Option<String>,
    /// `name` (default) | `extension` | `content`.
    #[serde(default)]
    pub field: Option<String>,
    #[serde(default)]
    pub regex: Option<bool>,
    /// mtime window, unix epoch seconds.
    #[serde(default)]
    pub since: Option<i64>,
    #[serde(default)]
    pub until: Option<i64>,
    #[serde(rename = "minSize", default)]
    pub min_size: Option<u64>,
    #[serde(rename = "maxSize", default)]
    pub max_size: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct OsInfo {
    pub name: String,
    pub version: String,
    pub arch: String,
    pub cores: u32,
}

#[derive(Debug, Clone, Serialize)]
pub struct Security {
    pub firewall: Option<bool>,
    #[serde(rename = "diskEncryption")]
    pub disk_encryption: Option<bool>,
    pub sip: Option<bool>,
    #[serde(rename = "pendingUpdates")]
    pub pending_updates: Option<u32>,
    /// Correctifs de sécurité en attente, distingués du total : quarante mises
    /// à jour sans sécurité ne sont qu'un retard d'entretien, une seule faille
    /// non corrigée est une porte.
    #[serde(rename = "pendingSecurityUpdates")]
    pub pending_security_updates: Option<u32>,
    /// Unix ms du dernier contrôle des mises à jour : c'est son ancienneté qui
    /// fait le constat, pas le nombre.
    #[serde(rename = "updatesCheckedAt")]
    pub updates_checked_at: Option<i64>,
    /// `PermitRootLogin` du serveur SSH.
    #[serde(rename = "sshRootLogin")]
    pub ssh_root_login: Option<bool>,
    /// `PasswordAuthentication` du serveur SSH.
    #[serde(rename = "sshPasswordAuth")]
    pub ssh_password_auth: Option<bool>,
    /// `selinux-enforcing` | `selinux-permissive` | `apparmor` | `none`.
    #[serde(rename = "mandatoryAccessControl")]
    pub mandatory_access_control: Option<&'static str>,
    /// Des correctifs installés attendent un redémarrage pour prendre effet.
    #[serde(rename = "rebootRequired")]
    pub reboot_required: Option<bool>,
}

/// One *program* at sample time, aggregated across every PID sharing its name.
/// Fields beyond CPU/memory are best-effort: `None` means "couldn't be read"
/// (platform gap or missing privileges), never a misleading zero.
#[derive(Debug, Clone, Serialize)]
pub struct ProcessInfo {
    pub name: String,
    /// Chemin de l'exécutable, et seconde moitié de la clé d'agrégation :
    /// deux binaires homonymes rangés à des endroits différents sont deux
    /// programmes (c'est derrière quoi un imposteur se cache). `None` quand la
    /// plateforme ou les droits ne l'exposent pas ; la règle serveur reste alors muette.
    #[serde(rename = "execPath")]
    pub exec_path: Option<String>,
    /// L'exécutable a été effacé du disque mais le processus tourne toujours
    /// (implant résident en mémoire). `None` là où la plateforme ne l'expose pas.
    pub deleted: Option<bool>,
    /// Fil du noyau (`PF_KTHREAD`), qui n'a ni exécutable ni nom stable : le
    /// noyau recycle ses kworkers en encodant un CPU et un index dedans. Le
    /// serveur les écarte de la dérive. `None` hors Linux.
    pub kernel: Option<bool>,
    /// Number of PIDs aggregated under this name.
    pub instances: u32,
    #[serde(rename = "cpuPercent")]
    pub cpu_percent: f64,
    #[serde(rename = "memBytes")]
    pub mem_bytes: u64,
    /// Summed thread count; `None` on macOS (`ps` exposes no thread column).
    pub threads: Option<u32>,
    /// Owning OS account (the most frequent one among the aggregated PIDs).
    pub user: Option<String>,
    /// Age of the oldest instance, in seconds.
    #[serde(rename = "uptimeSeconds")]
    pub uptime_seconds: Option<u64>,
    /// Cumulative bytes read/written; `None` when unreadable (privileges) or
    /// unsupported (macOS has no `/proc`).
    #[serde(rename = "diskReadBytes")]
    pub disk_read_bytes: Option<u64>,
    #[serde(rename = "diskWriteBytes")]
    pub disk_write_bytes: Option<u64>,
    /// Established connections to one of this program's listening ports
    /// (inbound) and away from it (outbound). Byte counters per process are not
    /// collected: no OS exposes them without eBPF/packet capture.
    #[serde(rename = "connIn")]
    pub conn_in: Option<u32>,
    #[serde(rename = "connOut")]
    pub conn_out: Option<u32>,
    /// Ports this program listens on (ascending, deduped).
    #[serde(rename = "listenPorts")]
    pub listen_ports: Vec<u16>,
}

/// An entry a folder archive left out or read while it changed, and why.
#[derive(Debug, Clone, Serialize)]
pub struct ArchiveSample {
    pub path: String,
    pub reason: String,
}

/// One exclusion of a walked folder (`path` = exact rel path or dir prefix,
/// `name` = exact path component, `regex` = linear-time regex on the rel path).
#[derive(Debug, Clone, Deserialize)]
pub struct PathExclusion {
    pub kind: String,
    pub pattern: String,
}

/// One CloudSync share assigned to this device (pushed via `sync.config`).
#[derive(Debug, Clone, Deserialize)]
pub struct SyncShareAssignment {
    #[serde(rename = "shareId")]
    pub share_id: i64,
    #[serde(rename = "localPath")]
    pub local_path: String,
    /// `active` | `paused` (share-level OR device-level pause, pre-merged).
    pub status: String,
    pub exclusions: Vec<PathExclusion>,
    /// Plafond de débit des MONTÉES en octets/s ; `None` = illimité. Appliqué
    /// ici parce que l'agent est l'émetteur : brider côté serveur ne ferait que
    /// gonfler les tampons intermédiaires sans ralentir la lecture du disque.
    #[serde(rename = "rateUpBps", default)]
    pub rate_up_bps: Option<u64>,
    /// Rétention de `.deveye-trash/`, en jours.
    #[serde(rename = "trashKeepDays", default = "default_trash_days")]
    pub trash_keep_days: u64,
    /// Set on an end-to-end encrypted share (see `sync::e2e`).
    #[serde(default)]
    pub encryption: Option<SyncEncryption>,
    /// The share lets the server write into its sensitive folders (see
    /// `sync::paths::SensitiveWrites`).
    #[serde(rename = "sensitiveWrites", default)]
    pub sensitive_writes: bool,
}

/// The encryption of a share as the server pushes it to this device.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct SyncEncryption {
    /// The share secret sealed for this device's public key (base64), `None`
    /// while nobody has given it to this device.
    #[serde(rename = "wrappedKey")]
    pub wrapped_key: Option<String>,
}

/// What the server kept of an earlier encrypted push (see `sync.push`).
#[derive(Debug, Clone, Deserialize)]
pub struct SyncPushResume {
    /// The blob's 17-byte header, base64.
    pub header: String,
    /// The 12-byte nonce of each kept block, in order, base64.
    pub nonces: String,
    /// Hex SHA-256 of the kept blocks' tags laid end to end.
    pub tags: String,
}

fn default_trash_days() -> u64 {
    7
}

fn default_dir_kind() -> String {
    "dir".to_string()
}

/// Why the scan could not index a path (mirrors `syncSkipReasonSchema`). The
/// server treats the path, and anything under it, as unknown: never deleted.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SyncSkipReason {
    Unreadable,
    Unportable,
    Symlink,
    Special,
    NonUtf8,
}

/// One entry of a CloudSync scan (mirrors `syncIndexEntrySchema`). `mtime` is
/// unix milliseconds; `hash` is the SHA-256 (hex) of the file content.
#[derive(Debug, Clone, Serialize)]
pub struct SyncIndexEntry {
    #[serde(rename = "relPath")]
    pub rel_path: String,
    /// `file`, `dir` for an EMPTY directory (populated ones are implicit), or
    /// `skipped` for a path the scan saw but could not index.
    pub kind: String,
    pub hash: String,
    pub size: u64,
    pub mtime: i64,
    /// Unix permission bits; `None` on Windows, which the server reads as
    /// "unknown", not as "no permission".
    pub mode: Option<u32>,
    /// Set on a `skipped` entry only.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<SyncSkipReason>,
}

impl SyncIndexEntry {
    /// A path the last walk held and this delta no longer finds.
    pub fn gone(rel_path: String) -> Self {
        Self {
            rel_path,
            kind: "gone".to_string(),
            hash: String::new(),
            size: 0,
            mtime: 0,
            mode: None,
            reason: None,
        }
    }

    pub fn skipped(rel_path: String, reason: SyncSkipReason) -> Self {
        Self {
            rel_path,
            kind: "skipped".to_string(),
            hash: String::new(),
            size: 0,
            mtime: 0,
            mode: None,
            reason: Some(reason),
        }
    }
}

/// Messages the agent sends to the server over the `/agent` WebSocket.
#[derive(Debug, Serialize)]
#[serde(tag = "command", content = "payload")]
pub enum ClientMessage {
    #[serde(rename = "agent.hello")]
    Hello {
        #[serde(rename = "agentVersion")]
        agent_version: String,
        /// Build target id (e.g. `linux-x86_64`); omitted when unknown. Lets the
        /// server resolve which binary to push for a self-update.
        #[serde(skip_serializing_if = "Option::is_none")]
        target: Option<String>,
        /// This machine's public key (see `device_key`); omitted when the key
        /// pair could not be read or written, which leaves the server's as it is.
        #[serde(rename = "deviceKey", skip_serializing_if = "Option::is_none")]
        device_key: Option<String>,
    },
    #[serde(rename = "metrics.batch")]
    MetricsBatch {
        #[serde(rename = "deviceId")]
        device_id: String,
        snapshots: Vec<MetricSnapshot>,
    },
    /// Manifeste des surfaces de persistance (Sentinelle).
    #[serde(rename = "agent.integrity")]
    Integrity {
        #[serde(rename = "deviceId")]
        device_id: String,
        // Boxé comme `Report` : une des plus grosses variantes (clippy::large_enum_variant).
        integrity: Box<crate::integrity::IntegrityReport>,
    },
    /// Fenêtre d'issues d'authentification (Sentinelle).
    #[serde(rename = "agent.authEvents")]
    AuthEvents {
        #[serde(rename = "deviceId")]
        device_id: String,
        auth: Box<crate::authlog::AuthWindow>,
    },
    #[serde(rename = "agent.report")]
    Report {
        #[serde(rename = "deviceId")]
        device_id: String,
        // Boxed: by far the largest variant (clippy::large_enum_variant); the
        // wire shape is unchanged.
        report: Box<DeviceReport>,
    },
    /// Outcome of an `agent.destroy`: whether the agent wiped itself successfully.
    #[serde(rename = "agent.destroyed")]
    Destroyed {
        #[serde(rename = "deviceId")]
        device_id: String,
        ok: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    /// Outcome of an `agent.update`: whether the new binary verified and swapped in.
    #[serde(rename = "agent.updated")]
    Updated {
        #[serde(rename = "deviceId")]
        device_id: String,
        ok: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        version: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    /// Outcome of an `agent.service` persistence/privilege change.
    #[serde(rename = "agent.serviceResult")]
    ServiceResult {
        #[serde(rename = "deviceId")]
        device_id: String,
        action: String,
        ok: bool,
        #[serde(rename = "needsManualCommand", skip_serializing_if = "Option::is_none")]
        needs_manual_command: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    /// Outcome of an `agent.power` system power action (shutdown/reboot/suspend…).
    #[serde(rename = "agent.powerResult")]
    PowerResult {
        #[serde(rename = "deviceId")]
        device_id: String,
        action: String,
        ok: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    /// Reply to `log.sources`: the log sources discovered on the host.
    #[serde(rename = "log.sourcesResult")]
    LogSourcesResult {
        #[serde(rename = "deviceId")]
        device_id: String,
        sources: Vec<LogSource>,
    },
    /// Reply to `log.query`: one chunk of matched log lines (last one `done: true`).
    #[serde(rename = "log.lines")]
    LogLines {
        #[serde(rename = "deviceId")]
        device_id: String,
        #[serde(rename = "queryId")]
        query_id: String,
        lines: Vec<LogLine>,
        done: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    /// The TCP connection of a `tunnel.open` is up.
    #[serde(rename = "tunnel.opened")]
    TunnelOpened {
        #[serde(rename = "deviceId")]
        device_id: String,
        #[serde(rename = "tunnelId")]
        tunnel_id: String,
    },
    /// Bytes read from a tunnel's target (`data` is base64). Spends one credit.
    #[serde(rename = "tunnel.data")]
    TunnelData {
        #[serde(rename = "deviceId")]
        device_id: String,
        #[serde(rename = "tunnelId")]
        tunnel_id: String,
        data: String,
    },
    /// A tunnel ended; `error` unless the target closed it.
    #[serde(rename = "tunnel.closed")]
    TunnelClosed {
        #[serde(rename = "deviceId")]
        device_id: String,
        #[serde(rename = "tunnelId")]
        tunnel_id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    /// The answer to the opening message of an order: the channel is open.
    #[serde(rename = "chan.accept")]
    ChanAccept {
        #[serde(rename = "deviceId")]
        device_id: String,
        #[serde(rename = "channelId")]
        channel_id: String,
        /// Base64 of the handshake's second message.
        answer: String,
    },
    /// One sealed frame of a channel (`sealed` is base64). Spends one credit.
    #[serde(rename = "chan.data")]
    ChanData {
        #[serde(rename = "deviceId")]
        device_id: String,
        #[serde(rename = "channelId")]
        channel_id: String,
        seq: u64,
        last: bool,
        sealed: String,
    },
    /// More credits for the browser's frames, as this machine consumes them.
    #[serde(rename = "chan.credit")]
    ChanCredit {
        #[serde(rename = "deviceId")]
        device_id: String,
        #[serde(rename = "channelId")]
        channel_id: String,
        credits: u32,
    },
    /// The channel is gone here, the last frame for its id. `error` when it
    /// did not end with a sealed last frame.
    #[serde(rename = "chan.closed")]
    ChanClosed {
        #[serde(rename = "deviceId")]
        device_id: String,
        #[serde(rename = "channelId")]
        channel_id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    /// A directory listing (reply to `files.list`).
    #[serde(rename = "files.listing")]
    FilesListing {
        #[serde(rename = "deviceId")]
        device_id: String,
        #[serde(rename = "opId")]
        op_id: String,
        listing: Option<FileListing>,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    /// Recursive usage of a directory's children (reply to `files.analyze`).
    #[serde(rename = "files.usage")]
    FilesUsage {
        #[serde(rename = "deviceId")]
        device_id: String,
        #[serde(rename = "opId")]
        op_id: String,
        entries: Vec<FileUsageEntry>,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    /// Search hits (reply to `files.search`).
    #[serde(rename = "files.matches")]
    FilesMatches {
        #[serde(rename = "deviceId")]
        device_id: String,
        #[serde(rename = "opId")]
        op_id: String,
        matches: Vec<FileMatch>,
        truncated: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    /// Outcome of a `files.mutate` (delete/mkdir/rename) or an upload.
    #[serde(rename = "files.opResult")]
    FilesOpResult {
        #[serde(rename = "deviceId")]
        device_id: String,
        #[serde(rename = "opId")]
        op_id: String,
        op: String,
        ok: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    /// One chunk of a downloaded file (`data` base64; the last carries `done`).
    #[serde(rename = "files.chunk")]
    FilesChunk {
        #[serde(rename = "deviceId")]
        device_id: String,
        #[serde(rename = "opId")]
        op_id: String,
        data: String,
        done: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    /// One piece of a folder archive (`data` base64). Spends one credit.
    #[serde(rename = "files.archiveChunk")]
    FilesArchiveChunk {
        #[serde(rename = "deviceId")]
        device_id: String,
        #[serde(rename = "opId")]
        op_id: String,
        seq: u64,
        data: String,
    },
    /// A folder archive is still walking but has no piece to send yet.
    #[serde(rename = "files.archiveProgress")]
    FilesArchiveProgress {
        #[serde(rename = "deviceId")]
        device_id: String,
        #[serde(rename = "opId")]
        op_id: String,
        entries: u64,
        #[serde(rename = "bytesRead")]
        bytes_read: u64,
    },
    /// How a folder archive ended: the last frame of the operation.
    #[serde(rename = "files.archiveEnd")]
    FilesArchiveEnd {
        #[serde(rename = "deviceId")]
        device_id: String,
        #[serde(rename = "opId")]
        op_id: String,
        ok: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
        files: u64,
        dirs: u64,
        #[serde(rename = "bytesRead")]
        bytes_read: u64,
        skipped: u64,
        changed: u64,
        samples: Vec<ArchiveSample>,
    },
    /// CloudSync: the local watcher saw the share's folder change (debounced).
    #[serde(rename = "sync.changed")]
    SyncChanged {
        #[serde(rename = "deviceId")]
        device_id: String,
        #[serde(rename = "shareId")]
        share_id: i64,
    },
    /// CloudSync: one batch of scanned index entries (last carries `done`).
    #[serde(rename = "sync.index")]
    SyncIndex {
        #[serde(rename = "deviceId")]
        device_id: String,
        #[serde(rename = "sessionId")]
        session_id: String,
        #[serde(rename = "shareId")]
        share_id: i64,
        entries: Vec<SyncIndexEntry>,
        done: bool,
        /// Le disque a-t-il été parcouru en entier ? Toujours sérialisé : un
        /// serveur récent en a besoin pour distinguer « rien à signaler » d'un
        /// scan complet qui n'a rien trouvé, et un parcours partiel d'un
        /// parcours complet qui a retrouvé l'empreinte attendue.
        scanned: bool,
        /// Keyed hashes (encrypted share). Always serialized: the server
        /// refuses an encrypted share's index without it.
        encrypted: bool,
        /// The entries are only what changed since the last walk (`gone` lines
        /// for what disappeared); `fingerprint` describes the whole index.
        delta: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        fingerprint: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    /// CloudSync: one upload chunk (reply to `sync.push`); the final frame
    /// carries the observed mtime, plus hash and size when the whole file was
    /// read, so the server can detect a file that changed mid-read (it then
    /// discards the transfer). A resumed push (`startOffset > 0`) sends no
    /// hash: the server verifies the whole blob at finalize.
    #[serde(rename = "sync.chunk")]
    SyncChunk {
        #[serde(rename = "deviceId")]
        device_id: String,
        #[serde(rename = "opId")]
        op_id: String,
        data: String,
        done: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        hash: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        size: Option<u64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        mtime: Option<i64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
        /// Rank of the frame within a windowed push, `None` on a free stream.
        #[serde(skip_serializing_if = "Option::is_none")]
        seq: Option<u64>,
        /// The server's partial of an encrypted push does not encrypt the file
        /// as it is now: it must drop it.
        #[serde(rename = "stalePartial", skip_serializing_if = "Option::is_none")]
        stale_partial: Option<bool>,
    },
    /// CloudSync: flow-control credit — chunk `seq` of a `sync.applyChunk` landed.
    #[serde(rename = "sync.ack")]
    SyncAck {
        #[serde(rename = "deviceId")]
        device_id: String,
        #[serde(rename = "opId")]
        op_id: String,
        seq: u64,
    },
    /// CloudSync: outcome of a local op (`apply` install, `delete` to trash, `push`).
    #[serde(rename = "sync.opResult")]
    SyncOpResult {
        #[serde(rename = "deviceId")]
        device_id: String,
        #[serde(rename = "opId")]
        op_id: String,
        op: String,
        ok: bool,
        /// `applyReady` seulement : octets de clair déjà détenus pour ce hash,
        /// pour que le serveur ne renvoie que ce qui manque.
        #[serde(rename = "resumeFrom", skip_serializing_if = "Option::is_none")]
        resume_from: Option<u64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    /// CloudSync: the op is still being worked on locally (long re-read or
    /// hash). Sent about every 15 s; the server only re-arms its silence
    /// timeout. For a scan, `op_id` is the scan's session id.
    #[serde(rename = "sync.busy")]
    SyncBusy {
        #[serde(rename = "deviceId")]
        device_id: String,
        #[serde(rename = "opId")]
        op_id: String,
    },
    /// First reply to `pkg.list`: the update tools present, without counts.
    #[serde(rename = "pkg.listResult")]
    PkgListResult {
        #[serde(rename = "deviceId")]
        device_id: String,
        managers: Vec<PackageManagerInfo>,
    },
    /// Reply to `pkg.inventory`: the installed system packages.
    #[serde(rename = "pkg.inventoryResult")]
    PkgInventoryResult {
        #[serde(rename = "deviceId")]
        device_id: String,
        inventory: PackageInventory,
    },
    /// Then one per managed tool of that list, as its probe finishes: its
    /// pending count, `None` when the tool gave none.
    #[serde(rename = "pkg.count")]
    PkgCount {
        #[serde(rename = "deviceId")]
        device_id: String,
        manager: String,
        #[serde(rename = "pendingCount")]
        pending_count: Option<u32>,
    },
    /// One live output line of an in-progress `pkg.upgrade`.
    #[serde(rename = "pkg.progress")]
    PkgProgress {
        #[serde(rename = "deviceId")]
        device_id: String,
        manager: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        percent: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        phase: Option<String>,
        line: String,
    },
    /// Final outcome of a `pkg.upgrade`.
    #[serde(rename = "pkg.done")]
    PkgDone {
        #[serde(rename = "deviceId")]
        device_id: String,
        manager: String,
        ok: bool,
        #[serde(rename = "rebootRequired", skip_serializing_if = "Option::is_none")]
        reboot_required: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    /// Reply to `docker.inventory`: the host's containers, images, volumes and networks.
    #[serde(rename = "docker.inventoryResult")]
    DockerInventoryResult {
        #[serde(rename = "deviceId")]
        device_id: String,
        inventory: DockerInventory,
    },
    /// Reply to `docker.stats`: one resource sample per running container.
    #[serde(rename = "docker.statsResult")]
    DockerStatsResult {
        #[serde(rename = "deviceId")]
        device_id: String,
        stats: Vec<DockerStat>,
    },
    /// One live output line of a long `docker.action`.
    #[serde(rename = "docker.progress")]
    DockerProgress {
        #[serde(rename = "deviceId")]
        device_id: String,
        #[serde(rename = "opId")]
        op_id: String,
        line: String,
    },
    /// Final outcome of a `docker.action`.
    #[serde(rename = "docker.done")]
    DockerDone {
        #[serde(rename = "deviceId")]
        device_id: String,
        #[serde(rename = "opId")]
        op_id: String,
        action: String,
        ok: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
}

/// Messages the server sends back to the agent.
#[derive(Debug, Deserialize)]
#[serde(tag = "command", content = "payload")]
pub enum ServerMessage {
    #[serde(rename = "agent.ack")]
    Ack { received: u32 },
    #[serde(rename = "agent.error")]
    Error { code: String, message: String },
    /// Push a fresh sample + report immediately (user clicked "refresh").
    #[serde(rename = "agent.collect")]
    Collect {},
    /// Relevé Sentinelle immédiat (persistance + authentification). Distinct de
    /// `Collect` : celui-là coûte quelques millisecondes, celui-ci empreinte des
    /// centaines de fichiers.
    #[serde(rename = "agent.scan")]
    Scan {},
    /// Self-destruct: wipe local config + binary and exit (device being deleted).
    #[serde(rename = "agent.destroy")]
    Destroy {},
    /// Self-update: download, verify (sha256 + ed25519 signature) and swap in a
    /// newer binary for `target_id`, then restart.
    #[serde(rename = "agent.update")]
    Update {
        #[serde(rename = "targetId")]
        target_id: String,
        version: String,
        sha256: String,
        signature: String,
    },
    /// Persistence/privilege change: `action` is one of `autostart-on` |
    /// `autostart-off` | `elevate` | `drop`.
    #[serde(rename = "agent.service")]
    Service { action: String },
    /// System power action: `action` is one of `shutdown` | `reboot` | `suspend` |
    /// `hibernate` | `lock`. The agent applies it best-effort and replies
    /// `agent.powerResult`.
    #[serde(rename = "agent.power")]
    Power { action: String },
    /// Enumerate the host's log sources (replies `log.sourcesResult`).
    #[serde(rename = "log.sources")]
    LogSources {},
    /// Run one log query; streams `log.lines` back, the last with `done: true`.
    #[serde(rename = "log.query")]
    LogQuery {
        #[serde(rename = "queryId")]
        query_id: String,
        #[serde(rename = "sourceId")]
        source_id: String,
        #[serde(default)]
        filter: Option<LogFilter>,
        #[serde(default)]
        limit: Option<u32>,
        /// Lines to skip from the `anchor` end before the returned window.
        #[serde(default)]
        offset: Option<u32>,
        #[serde(default)]
        anchor: Option<LogAnchor>,
    },
    /// Open an interactive PTY session over an encrypted channel. `user`,
    /// when set, runs the shell under that account (`su -l`); otherwise it's
    /// the account the agent runs as. `opening` is the browser's handshake
    /// message, base64.
    #[serde(rename = "term.open")]
    TermOpen {
        #[serde(rename = "channelId")]
        channel_id: String,
        cols: u16,
        rows: u16,
        #[serde(default)]
        user: Option<String>,
        opening: String,
    },
    /// One sealed frame of a channel (`sealed` is base64).
    #[serde(rename = "chan.data")]
    ChanData {
        #[serde(rename = "channelId")]
        channel_id: String,
        seq: u64,
        last: bool,
        sealed: String,
    },
    /// More credits for this machine's frames on a channel.
    #[serde(rename = "chan.credit")]
    ChanCredit {
        #[serde(rename = "channelId")]
        channel_id: String,
        credits: u32,
    },
    /// Close a channel. Nothing is sent back: the server has already forgotten it.
    #[serde(rename = "chan.close")]
    ChanClose {
        #[serde(rename = "channelId")]
        channel_id: String,
    },
    /// Open a TCP connection from this machine to `host:port` and relay it,
    /// `window` credits up front (see `tunnel.rs`).
    #[serde(rename = "tunnel.open")]
    TunnelOpen {
        #[serde(rename = "tunnelId")]
        tunnel_id: String,
        host: String,
        port: u16,
        window: u32,
    },
    /// Bytes (base64) for a tunnel's target.
    #[serde(rename = "tunnel.write")]
    TunnelWrite {
        #[serde(rename = "tunnelId")]
        tunnel_id: String,
        data: String,
    },
    /// More credits for a tunnel.
    #[serde(rename = "tunnel.credit")]
    TunnelCredit {
        #[serde(rename = "tunnelId")]
        tunnel_id: String,
        credits: u32,
    },
    /// Close a tunnel; nothing goes back, the server has forgotten it.
    #[serde(rename = "tunnel.close")]
    TunnelClose {
        #[serde(rename = "tunnelId")]
        tunnel_id: String,
    },
    /// List a directory (replies `files.listing`).
    #[serde(rename = "files.list")]
    FilesList {
        #[serde(rename = "opId")]
        op_id: String,
        path: String,
    },
    /// Analyse a directory's recursive usage (replies `files.usage`).
    #[serde(rename = "files.analyze")]
    FilesAnalyze {
        #[serde(rename = "opId")]
        op_id: String,
        path: String,
    },
    /// Recursively search a directory (replies `files.matches`).
    #[serde(rename = "files.search")]
    FilesSearch {
        #[serde(rename = "opId")]
        op_id: String,
        path: String,
        filter: FileSearchFilter,
    },
    /// Mutate the filesystem: delete / mkdir / rename (replies `files.opResult`).
    #[serde(rename = "files.mutate")]
    FilesMutate {
        #[serde(rename = "opId")]
        op_id: String,
        op: String,
        path: String,
        #[serde(default)]
        dest: Option<String>,
    },
    /// Download a file (streams `files.chunk`).
    #[serde(rename = "files.download")]
    FilesDownload {
        #[serde(rename = "opId")]
        op_id: String,
        path: String,
    },
    /// Archive a folder as a `.tar.gz`, streamed as `files.archiveChunk` pieces
    /// under credits: `window` up front, more with `files.archiveCredit`.
    #[serde(rename = "files.archive")]
    FilesArchive {
        #[serde(rename = "opId")]
        op_id: String,
        path: String,
        exclusions: Vec<PathExclusion>,
        #[serde(rename = "oneFileSystem")]
        one_file_system: bool,
        window: u32,
    },
    /// More credits for a folder archive.
    #[serde(rename = "files.archiveCredit")]
    FilesArchiveCredit {
        #[serde(rename = "opId")]
        op_id: String,
        credits: u32,
    },
    /// Stop a folder archive (it still ends with `files.archiveEnd`).
    #[serde(rename = "files.archiveCancel")]
    FilesArchiveCancel {
        #[serde(rename = "opId")]
        op_id: String,
    },
    /// Upload one chunk of a file at `offset` (base64 `data`; confirms on `done`).
    #[serde(rename = "files.upload")]
    FilesUpload {
        #[serde(rename = "opId")]
        op_id: String,
        path: String,
        offset: u64,
        data: String,
        done: bool,
    },
    /// CloudSync: full assignment list (on connect + on any change). Replaces
    /// the previous set: shares absent from the list stop being watched.
    #[serde(rename = "sync.config")]
    SyncConfig { shares: Vec<SyncShareAssignment> },
    /// CloudSync: scan the share's local folder (streams `sync.index` batches).
    #[serde(rename = "sync.scan")]
    SyncScan {
        #[serde(rename = "sessionId")]
        session_id: String,
        #[serde(rename = "shareId")]
        share_id: i64,
        /// `delta` autorise la réponse rapide et le parcours partiel, `full`
        /// impose le parcours complet. Champ absent = scan complet : la
        /// dissymétrie de version dégrade vers « on parcourt », jamais vers
        /// « on saute ».
        #[serde(default)]
        mode: Option<String>,
        /// The baseline fingerprint the server holds for this device: a full
        /// walk that finds it again sends no entries. With `paths`, it leaves
        /// their lines out.
        #[serde(default)]
        expected: Option<String>,
        /// Paths the reply restates even when unchanged (the ones the server
        /// holds in error): an entry, `gone`, or a `skipped` line. Not empty:
        /// no fast reply.
        #[serde(default)]
        paths: Vec<String>,
    },
    /// CloudSync: upload one local file (streams `sync.chunk`).
    #[serde(rename = "sync.push")]
    SyncPush {
        #[serde(rename = "opId")]
        op_id: String,
        #[serde(rename = "shareId")]
        share_id: i64,
        #[serde(rename = "relPath")]
        rel_path: String,
        /// Reprise : octets déjà détenus par le serveur, à ne pas renvoyer.
        #[serde(rename = "startOffset", default)]
        start_offset: u64,
        /// Unacknowledged data frames allowed in flight. Absent (an older
        /// server): stream freely.
        #[serde(default)]
        window: Option<u32>,
        /// The hash the scan announced; an encrypted push binds its blocks to it.
        #[serde(default)]
        hash: Option<String>,
        /// Encrypted share resumed past 0: what the server kept.
        #[serde(default)]
        resume: Option<SyncPushResume>,
    },
    /// CloudSync: data frame `seq` of a windowed push was written, one credit back.
    #[serde(rename = "sync.pushAck")]
    SyncPushAck {
        #[serde(rename = "opId")]
        op_id: String,
        seq: u64,
    },
    /// CloudSync: one download chunk to install (hash/size/mtime repeated on
    /// every frame; ack each chunk; on `done` verify then rename atomically).
    #[serde(rename = "sync.applyChunk")]
    SyncApplyChunk {
        #[serde(rename = "opId")]
        op_id: String,
        #[serde(rename = "shareId")]
        share_id: i64,
        #[serde(rename = "relPath")]
        rel_path: String,
        seq: u64,
        data: String,
        done: bool,
        hash: String,
        size: u64,
        mtime: i64,
        #[serde(default)]
        mode: Option<u32>,
        /// Offset de clair décidé par le SERVEUR pour cette reprise : l'agent
        /// tronque son temporaire à cette valeur, jamais à la sienne.
        #[serde(rename = "resumeFrom", default)]
        resume_from: u64,
    },
    /// CloudSync: prepare a download. The agent replies `sync.opResult` with
    /// `op: "applyReady"` and the number of plaintext bytes it already holds for
    /// this exact hash, so the server only resends what is missing.
    // `rel_path`/`size`/`mtime`/`mode` sont portés par le protocole, mais
    // l'amorce n'a besoin que du hash, qui seul identifie le partiel réutilisable.
    #[allow(dead_code)]
    #[serde(rename = "sync.applyStart")]
    SyncApplyStart {
        #[serde(rename = "opId")]
        op_id: String,
        #[serde(rename = "shareId")]
        share_id: i64,
        #[serde(rename = "relPath")]
        rel_path: String,
        hash: String,
        size: u64,
        mtime: i64,
        #[serde(default)]
        mode: Option<u32>,
    },
    /// CloudSync: create an empty directory (no bytes transferred). The
    /// counterpart of `sync.applyChunk` for `dir` index entries, and the way a
    /// permission-only change reaches a device.
    #[serde(rename = "sync.applyDir")]
    SyncApplyDir {
        #[serde(rename = "opId")]
        op_id: String,
        #[serde(rename = "shareId")]
        share_id: i64,
        #[serde(rename = "relPath")]
        rel_path: String,
        /// `dir` autorise la création du chemin ; `file` ne fait qu'ajuster le
        /// mode d'un chemin existant.
        #[serde(default = "default_dir_kind")]
        kind: String,
        #[serde(default)]
        mode: Option<u32>,
    },
    /// CloudSync: install content the device ALREADY holds elsewhere in the
    /// share (rename, move, copy). The agent verifies the source's hash before
    /// copying; on any failure the server falls back to a chunked download.
    #[serde(rename = "sync.applyLocal")]
    SyncApplyLocal {
        #[serde(rename = "opId")]
        op_id: String,
        #[serde(rename = "shareId")]
        share_id: i64,
        #[serde(rename = "relPath")]
        rel_path: String,
        #[serde(rename = "sourceRelPath")]
        source_rel_path: String,
        hash: String,
        size: u64,
        mtime: i64,
        #[serde(default)]
        mode: Option<u32>,
    },
    /// CloudSync: rename a file in place. No transfer, no trash — the content
    /// does not move, only its path does.
    #[serde(rename = "sync.move")]
    SyncMove {
        #[serde(rename = "opId")]
        op_id: String,
        #[serde(rename = "shareId")]
        share_id: i64,
        #[serde(rename = "fromRelPath")]
        from_rel_path: String,
        #[serde(rename = "relPath")]
        rel_path: String,
        hash: String,
        size: u64,
        mtime: i64,
        #[serde(default)]
        mode: Option<u32>,
    },
    /// CloudSync: move a local file to the share's trash (`.deveye-trash/`).
    /// Only ever sent once a hash-verified server-side version exists.
    #[serde(rename = "sync.delete")]
    SyncDelete {
        #[serde(rename = "opId")]
        op_id: String,
        #[serde(rename = "shareId")]
        share_id: i64,
        #[serde(rename = "relPath")]
        rel_path: String,
        /// Asked for by the user: trashed even if changed since the scan or never indexed.
        #[serde(default)]
        force: bool,
    },
    /// CloudSync: rename in place, in its folder, a path its name keeps out of
    /// the share (the user picked the new name in the Journal).
    #[serde(rename = "sync.rename")]
    SyncRename {
        #[serde(rename = "opId")]
        op_id: String,
        #[serde(rename = "shareId")]
        share_id: i64,
        /// The current, non-portable path.
        #[serde(rename = "fromRelPath")]
        from_rel_path: String,
        #[serde(rename = "relPath")]
        rel_path: String,
    },
    /// List the update tools present (replies `pkg.listResult`), then count
    /// each managed one's pending updates (one `pkg.count` each).
    #[serde(rename = "pkg.list")]
    PkgList {},
    /// List the installed system packages (replies `pkg.inventoryResult`).
    #[serde(rename = "pkg.inventory")]
    PkgInventory {},
    /// Apply all updates of one manager, streaming `pkg.progress` then `pkg.done`.
    #[serde(rename = "pkg.upgrade")]
    PkgUpgrade { manager: String },
    /// Enumerate the host's containers, images, volumes and networks.
    #[serde(rename = "docker.inventory")]
    DockerInventory {},
    /// One-shot resource sample of the running containers.
    #[serde(rename = "docker.stats")]
    DockerStats {},
    /// Act on a container, image, volume or network. `target` is the object's
    /// own identifier, and the only server-supplied value that reaches a
    /// command line; the prunes carry none.
    #[serde(rename = "docker.action")]
    DockerAction {
        #[serde(rename = "opId")]
        op_id: String,
        engine: String,
        action: String,
        target: Option<String>,
    },
    /// Act on this agent *process*, not the machine: `restart`, `pause` (a
    /// control session only, see `crate::pause`) or `resume`. No reply frame.
    #[serde(rename = "agent.lifecycle")]
    Lifecycle { action: String },
    /// Per-device collection config (one cadence + capture mode), pushed by the
    /// server on connect and whenever the user changes it in the UI.
    #[serde(rename = "agent.config")]
    Config {
        /// The single collection interval: one tick = metrics + processes.
        #[serde(rename = "metricIntervalMs")]
        metric_interval_ms: u64,
        #[serde(rename = "processCapture")]
        process_capture: String,
        /// Sentinelle est-elle active sur cet appareil ? Éteinte, l'agent ne
        /// relève ni persistance ni authentification : une machine non
        /// surveillée ne doit pas voir ses journaux lus « au cas où ».
        #[serde(rename = "sentinelEnabled", default)]
        sentinel_enabled: Option<bool>,
        #[serde(rename = "integrityIntervalMs", default)]
        integrity_interval_ms: Option<u64>,
        #[serde(rename = "authEventsEnabled", default)]
        auth_events_enabled: Option<bool>,
    },
    /// A fresh device token replacing the one about to expire. Persisted at
    /// once: the next connection presents it.
    #[serde(rename = "agent.tokenRotate")]
    TokenRotate { token: String },
}

/// The orders that must carry the server's signature (mirrors
/// `SIGNED_AGENT_COMMANDS` in @deveye/types): what runs code, writes, moves or
/// deletes files, reads their content, changes the agent's privileges, its life
/// or its token, drives its containers, reaches into its network, or drives
/// what CloudSync writes. `sync.applyChunk` is not signed (a chunk per megabyte
/// would exhaust the nonce window) but only lands in a transfer a signed
/// `sync.applyStart` opened; `agent.update` is not signed so an agent that
/// predates this format can still be updated.
pub const SIGNED_COMMANDS: [&str; 22] = [
    "term.open",
    "files.mutate",
    "files.upload",
    "files.download",
    "files.archive",
    "sync.config",
    "sync.scan",
    "sync.push",
    "sync.applyStart",
    "sync.applyDir",
    "sync.applyLocal",
    "sync.move",
    "sync.delete",
    "sync.rename",
    "agent.service",
    "agent.power",
    "agent.destroy",
    "pkg.upgrade",
    "agent.lifecycle",
    "docker.action",
    "tunnel.open",
    "agent.tokenRotate",
];

/// Signature carried next to `command` and `payload` (see `orders.rs`).
#[derive(Debug, Deserialize)]
pub struct OrderSig {
    pub nonce: String,
    #[serde(rename = "issuedAt")]
    pub issued_at: i64,
    pub signature: String,
}

/// A server frame before it is interpreted: the payload is kept as the exact
/// bytes received, because that is what the signature covers. Unknown root
/// fields are refused, so a frame cannot carry anything the gate does not see.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Envelope<'a> {
    pub command: String,
    #[serde(borrow)]
    pub payload: &'a serde_json::value::RawValue,
    #[serde(default)]
    pub sig: Option<OrderSig>,
}

/// Standard server result envelope: `{ ok, data? , error? }`.
#[derive(Debug, Deserialize)]
pub struct ApiResult<T> {
    pub ok: bool,
    #[serde(default)]
    pub data: Option<T>,
    #[serde(default)]
    pub error: Option<ApiError>,
}

#[derive(Debug, Default, Deserialize)]
pub struct ApiError {
    pub code: String,
    pub message: String,
}

/// POST /api/agent/enroll request body.
#[derive(Debug, Serialize)]
pub struct EnrollRequest {
    pub code: String,
    pub name: String,
    pub fingerprint: String,
    pub platform: String,
    /// This machine's public key (see `device_key`), kept for a device this
    /// request creates.
    #[serde(rename = "deviceKey", skip_serializing_if = "Option::is_none")]
    pub device_key: Option<String>,
}

/// POST /api/agent/enroll response payload.
#[derive(Debug, Default, Deserialize)]
pub struct EnrollData {
    #[serde(rename = "deviceId")]
    pub device_id: String,
    #[serde(rename = "deviceToken")]
    pub device_token: String,
    /// The server's order-signing public key (base64 Ed25519), pinned in the
    /// config: high-impact orders are refused unless they carry its signature.
    #[serde(rename = "orderSigningKey")]
    pub order_signing_key: String,
    /// The enrolled device, so the agent can report the real status: `active` on
    /// a first link, `pending` on a re-link awaiting approval.
    #[serde(default)]
    pub device: Option<EnrolledDevice>,
}

#[derive(Debug, Default, Deserialize)]
pub struct EnrolledDevice {
    #[serde(default)]
    pub status: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_device_key_travels_in_the_hello_and_the_enrollment_or_not_at_all() {
        let hello = |device_key: Option<&str>| {
            serde_json::to_value(ClientMessage::Hello {
                agent_version: "1.2.3".into(),
                target: None,
                device_key: device_key.map(str::to_string),
            })
            .unwrap()
        };
        assert_eq!(hello(Some("KEY"))["payload"]["deviceKey"], "KEY");
        assert!(hello(None)["payload"].get("deviceKey").is_none());

        let enroll = |device_key: Option<&str>| {
            serde_json::to_value(EnrollRequest {
                code: "C".into(),
                name: "n".into(),
                fingerprint: "f".into(),
                platform: "linux".into(),
                device_key: device_key.map(str::to_string),
            })
            .unwrap()
        };
        assert_eq!(enroll(Some("KEY"))["deviceKey"], "KEY");
        assert!(enroll(None).get("deviceKey").is_none());
    }

    #[test]
    fn push_window_is_optional_and_acks_parse() {
        let old = r#"{"command":"sync.push","payload":{"opId":"o","shareId":1,"relPath":"a"}}"#;
        let Ok(ServerMessage::SyncPush { window, .. }) = serde_json::from_str(old) else {
            panic!("sync.push");
        };
        assert_eq!(window, None);

        let ack = r#"{"command":"sync.pushAck","payload":{"opId":"o","seq":7}}"#;
        let Ok(ServerMessage::SyncPushAck { op_id, seq }) = serde_json::from_str(ack) else {
            panic!("sync.pushAck");
        };
        assert_eq!((op_id.as_str(), seq), ("o", 7));
    }

    #[test]
    fn an_encrypted_assignment_and_push_parse() {
        let config = r#"{"command":"sync.config","payload":{"shares":[
            {"shareId":1,"localPath":"/a","status":"active","exclusions":[]},
            {"shareId":2,"localPath":"/b","status":"active","exclusions":[],"encryption":{"wrappedKey":null}},
            {"shareId":3,"localPath":"/c","status":"active","exclusions":[],"encryption":{"wrappedKey":"k"},"sensitiveWrites":true}
        ]}}"#;
        let Ok(ServerMessage::SyncConfig { shares }) = serde_json::from_str(config) else {
            panic!("sync.config");
        };
        let sensitive: Vec<_> = shares.iter().map(|s| s.sensitive_writes).collect();
        assert_eq!(sensitive, vec![false, false, true]);
        let encryption: Vec<_> = shares.iter().map(|s| s.encryption.clone()).collect();
        assert_eq!(
            encryption,
            vec![
                None,
                Some(SyncEncryption { wrapped_key: None }),
                Some(SyncEncryption {
                    wrapped_key: Some("k".into())
                })
            ]
        );

        let push = r#"{"command":"sync.push","payload":{"opId":"o","shareId":1,"relPath":"a",
            "startOffset":1048576,"hash":"ab","resume":{"header":"h","nonces":"n","tags":"t"}}}"#;
        let Ok(ServerMessage::SyncPush { hash, resume, .. }) = serde_json::from_str(push) else {
            panic!("sync.push");
        };
        assert_eq!(hash.as_deref(), Some("ab"));
        assert_eq!(resume.map(|r| r.nonces), Some("n".to_string()));
    }

    #[test]
    fn chunk_seq_is_left_out_of_a_free_stream() {
        let chunk = |seq| ClientMessage::SyncChunk {
            device_id: "d".into(),
            op_id: "o".into(),
            data: String::new(),
            done: true,
            hash: None,
            size: None,
            mtime: None,
            error: None,
            seq,
            stale_partial: None,
        };
        let free = serde_json::to_value(chunk(None)).unwrap();
        assert!(free["payload"].get("seq").is_none());
        let windowed = serde_json::to_value(chunk(Some(4))).unwrap();
        assert_eq!(windowed["payload"]["seq"], 4);
    }

    #[test]
    fn busy_frame_carries_device_and_op() {
        let busy = serde_json::to_value(ClientMessage::SyncBusy {
            device_id: "d".into(),
            op_id: "o".into(),
        })
        .unwrap();
        assert_eq!(busy["command"], "sync.busy");
        assert_eq!(
            busy["payload"],
            serde_json::json!({ "deviceId": "d", "opId": "o" })
        );
    }
}

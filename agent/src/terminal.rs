//! Interactive remote terminals: spawn a PTY running the agent user's shell per
//! session and bridge it to an encrypted channel (`channels.rs`). What is
//! typed, what the shell writes, a resize and the end travel sealed: the
//! server relays them and reads none.
//!
//! Each session pairs two OS threads with the async session loop:
//! - a **reader** thread pumps PTY output into a tokio channel (`TermEvent`),
//!   one read per credit of the channel: a browser that does not keep up
//!   leaves the output in the PTY, where it slows the shell down,
//! - a **writer** thread drains keystrokes from a std channel into the PTY,
//!   and says when each piece is written: its credit goes back only then.
//!
//! `TermManager` is owned by the session loop (single task), so its map needs no
//! locking. Sessions are killed on explicit close, on shell exit (reader EOF), and
//! on drop (socket close), so a disconnect never leaves an orphan shell.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::mpsc as std_mpsc;
use std::sync::Arc;

use anyhow::{Context, Result};
use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use tokio::sync::mpsc::Sender;

use crate::channels::{Channels, Credits};

/// What a session reports to the loop, which seals it for the browser.
pub enum TermEvent {
    Output {
        channel_id: String,
        data: Vec<u8>,
    },
    /// One piece of what the browser typed reached the PTY.
    Wrote {
        channel_id: String,
    },
    Exit {
        channel_id: String,
        code: Option<i32>,
        error: Option<String>,
    },
}

/// The fields of a `term.open` that travel in clear, in the order the
/// handshake binds them (mirrors `terminalClearFields` in @deveye/types).
pub fn clear_fields(cols: u16, rows: u16, user: Option<&str>) -> [String; 3] {
    [
        cols.to_string(),
        rows.to_string(),
        user.unwrap_or_default().to_string(),
    ]
}

/// The first byte of a sealed frame says what follows (mirrors
/// `terminalMessage` in @deveye/types). From the browser: what was typed, or
/// the new size. To the browser: what the shell wrote, or how it ended.
const TAG_BYTES: u8 = 0;
const TAG_RESIZE: u8 = 1;
const TAG_EXIT: u8 = 1;

/// What the shell wrote, as the browser reads it.
pub fn output_message(data: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(1 + data.len());
    out.push(TAG_BYTES);
    out.extend_from_slice(data);
    out
}

/// How the session ended: the body of the channel's last frame.
pub fn exit_message(code: Option<i32>, error: Option<&str>) -> Vec<u8> {
    let mut body = serde_json::Map::new();
    if let Some(code) = code {
        body.insert("code".into(), code.into());
    }
    if let Some(error) = error {
        // The browser refuses a longer reason.
        body.insert(
            "error".into(),
            error.chars().take(255).collect::<String>().into(),
        );
    }
    let mut out = vec![TAG_EXIT];
    out.extend_from_slice(serde_json::Value::Object(body).to_string().as_bytes());
    out
}

/// What became of a frame from the browser.
#[derive(Debug, PartialEq, Eq)]
pub enum Applied {
    /// Handed to the PTY's writer: a [`TermEvent::Wrote`] follows.
    Queued,
    /// Done: its credit goes back now.
    Done,
    /// Not a message a terminal knows.
    Unknown,
}

struct Session {
    /// Keystrokes go here; the writer thread drains it into the PTY. Dropping it
    /// (on close/manager-drop) ends that thread.
    input: std_mpsc::Sender<Vec<u8>>,
    /// Kept for resize.
    master: Box<dyn MasterPty + Send>,
    /// Kept to kill the shell on close.
    child: Box<dyn portable_pty::Child + Send + Sync>,
}

/// Owns the live terminal sessions for one agent connection.
pub struct TermManager {
    sessions: HashMap<String, Session>,
    tx: Sender<TermEvent>,
}

impl TermManager {
    pub fn new(tx: Sender<TermEvent>) -> Self {
        Self {
            sessions: HashMap::new(),
            tx,
        }
    }

    /// Answers a `term.open`: reads its opening message, opens the channel and
    /// the shell behind it. `Ok` is the answer to send back; `Err`, the reason
    /// nothing was opened.
    pub fn open_channel(
        &mut self,
        channels: &mut Channels,
        channel_id: &str,
        cols: u16,
        rows: u16,
        user: Option<String>,
        opening: &str,
    ) -> std::result::Result<String, String> {
        if requested(user.as_deref()).is_some_and(|name| !is_account_name(name)) {
            return Err("invalid account name".into());
        }
        let fields = clear_fields(cols, rows, user.as_deref());
        let opening = channels.read(channel_id, "term.open", &fields, opening)?;
        if !opening.payload().is_empty() {
            return Err("Ouverture de session illisible.".into());
        }
        let (answer, credits) = channels.accept(channel_id, opening, &[])?;
        let shell = build_shell(user.as_deref());
        if let Err(e) = self.spawn(channel_id.to_string(), cols, rows, shell, credits) {
            channels.close(channel_id);
            return Err(format!("{e:#}"));
        }
        Ok(answer)
    }

    /// Applies one message the browser sealed for this session.
    pub fn apply(&self, channel_id: &str, message: &[u8]) -> Applied {
        match message.split_first() {
            Some((&TAG_BYTES, data)) => {
                self.input(channel_id, data.to_vec());
                Applied::Queued
            }
            Some((&TAG_RESIZE, &[c0, c1, r0, r1])) => {
                self.resize(
                    channel_id,
                    u16::from_be_bytes([c0, c1]),
                    u16::from_be_bytes([r0, r1]),
                );
                Applied::Done
            }
            _ => Applied::Unknown,
        }
    }

    /// Spawn a PTY running `shell` for `channel_id` and start pumping I/O,
    /// one read per credit.
    fn spawn(
        &mut self,
        channel_id: String,
        cols: u16,
        rows: u16,
        shell: CommandBuilder,
        credits: Arc<Credits>,
    ) -> Result<()> {
        let pair = native_pty_system()
            .openpty(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .context("ouverture du PTY")?;
        let child = pair
            .slave
            .spawn_command(shell)
            .context("lancement du shell")?;
        // The child owns the slave now; drop our handle so the reader sees EOF when
        // the shell exits.
        drop(pair.slave);

        let mut reader = pair.master.try_clone_reader().context("lecteur PTY")?;
        let mut writer = pair.master.take_writer().context("écrivain PTY")?;

        // Reader thread → async loop. The credit is taken before the read: the
        // one in hand when the shell exits carries the last frame.
        let tx = self.tx.clone();
        let id_out = channel_id.clone();
        std::thread::spawn(move || {
            let mut buf = [0u8; 8192];
            while credits.take() {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        let ev = TermEvent::Output {
                            channel_id: id_out.clone(),
                            data: buf[..n].to_vec(),
                        };
                        if tx.blocking_send(ev).is_err() {
                            break;
                        }
                    }
                }
            }
            let _ = tx.blocking_send(TermEvent::Exit {
                channel_id: id_out,
                code: None,
                error: None,
            });
        });

        // Bounded by the channel's credits: one comes back per piece written.
        let (in_tx, in_rx) = std_mpsc::channel::<Vec<u8>>();
        let tx = self.tx.clone();
        let id_in = channel_id.clone();
        std::thread::spawn(move || {
            while let Ok(data) = in_rx.recv() {
                if writer.write_all(&data).is_err() {
                    break;
                }
                let _ = writer.flush();
                let wrote = TermEvent::Wrote {
                    channel_id: id_in.clone(),
                };
                if tx.blocking_send(wrote).is_err() {
                    break;
                }
            }
        });

        self.sessions.insert(
            channel_id,
            Session {
                input: in_tx,
                master: pair.master,
                child,
            },
        );
        Ok(())
    }

    /// Forward raw input bytes to a session's PTY (no-op for an unknown session).
    fn input(&self, channel_id: &str, data: Vec<u8>) {
        if let Some(s) = self.sessions.get(channel_id) {
            let _ = s.input.send(data);
        }
    }

    fn resize(&self, channel_id: &str, cols: u16, rows: u16) {
        if let Some(s) = self.sessions.get(channel_id) {
            let _ = s.master.resize(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            });
        }
    }

    /// Kill and forget a session. Dropping it ends the writer thread; killing the
    /// child makes the reader hit EOF and end too.
    pub fn close(&mut self, channel_id: &str) {
        if let Some(mut s) = self.sessions.remove(channel_id) {
            let _ = s.child.kill();
        }
    }
}

impl Drop for TermManager {
    fn drop(&mut self) {
        for (_, mut s) in self.sessions.drain() {
            let _ = s.child.kill();
        }
    }
}

/// The account a session names, when it names one.
fn requested(user: Option<&str>) -> Option<&str> {
    user.map(str::trim).filter(|u| !u.is_empty())
}

/// A name `su` reads as an account, never as one of its options.
fn is_account_name(name: &str) -> bool {
    !name.starts_with('-')
}

/// Would a shell opened for `user` be root's (an elevated one on Windows)?
/// Only a privileged agent hands one out: `su` asks any other for a password.
pub fn opens_root_shell(user: Option<&str>) -> bool {
    crate::config::privileged() && runs_as_root(user, account_uid)
}

/// Whether a privileged agent's shell for `user` runs as root: no account
/// named, or one of uid 0. An account that does not resolve counts as root,
/// since `su` falls back to it when it is given none.
#[cfg(unix)]
fn runs_as_root(user: Option<&str>, uid_of: impl Fn(&str) -> Option<u32>) -> bool {
    match requested(user) {
        None => true,
        Some(name) => !is_account_name(name) || uid_of(name).unwrap_or(0) == 0,
    }
}

/// Windows has no `su`: the shell is always the agent's own.
#[cfg(windows)]
fn runs_as_root(_user: Option<&str>, _uid_of: impl Fn(&str) -> Option<u32>) -> bool {
    true
}

/// The uid behind an account name, asked of `id`, which resolves it the way
/// `su` will (directory accounts included).
fn account_uid(name: &str) -> Option<u32> {
    crate::report::run("id", &["-u", name])?.trim().parse().ok()
}

/// The shell to run, with a sane terminal env and the agent user's home as cwd.
/// `user` (Unix only), when set to a *different* account, switches to it with
/// `su -l`: a login shell, so that user's rc files (oh-my-zsh, etc.) load. As
/// root this is seamless; otherwise `su` simply prompts for the password in the PTY.
fn build_shell(user: Option<&str>) -> CommandBuilder {
    #[cfg(windows)]
    let mut cmd = {
        let _ = user; // Windows has no `su`; always the agent's own shell.
        CommandBuilder::new(std::env::var("ComSpec").unwrap_or_else(|_| "cmd.exe".to_string()))
    };
    #[cfg(unix)]
    let mut cmd = {
        let me = crate::report::current_user();
        let switch = requested(user).filter(|u| *u != me.as_str());
        match switch {
            Some(u) => {
                let mut c = CommandBuilder::new("su");
                c.arg("-l");
                c.arg(u);
                c
            }
            None => CommandBuilder::new(
                std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".to_string()),
            ),
        }
    };
    cmd.env("TERM", "xterm-256color");
    if let Some(home) = dirs::home_dir() {
        cmd.cwd(home);
    }
    cmd
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use base64::Engine;

    use crate::channel::{self, testing::Browser, Frame};
    use crate::device_key::DeviceKey;

    fn uid_of(name: &str) -> Option<u32> {
        match name {
            "root" | "toor" => Some(0),
            "alice" => Some(1000),
            _ => None,
        }
    }

    #[test]
    fn only_a_named_account_that_is_not_root_keeps_a_privileged_shell_out_of_root() {
        assert!(runs_as_root(None, uid_of));
        assert!(runs_as_root(Some("  "), uid_of));
        assert!(runs_as_root(Some("root"), uid_of));
        assert!(
            runs_as_root(Some("toor"), uid_of),
            "uid 0 under another name"
        );
        assert!(!runs_as_root(Some("alice"), uid_of));
        assert!(!runs_as_root(Some(" alice "), uid_of));
        assert!(runs_as_root(Some("nobody-here"), uid_of), "unresolved");
    }

    #[test]
    fn the_system_tells_root_from_an_account_it_does_not_know() {
        assert_eq!(account_uid("root"), Some(0));
        assert_eq!(account_uid("deveye-no-such-account"), None);
    }

    #[test]
    fn a_name_su_would_read_as_an_option_is_never_an_account() {
        for name in ["-", "-l", "--help", "-s/bin/sh"] {
            assert!(!is_account_name(name), "{name}");
            // Even if something resolved it, `su` would get no account: root.
            assert!(runs_as_root(Some(name), |_| Some(1000)), "{name}");
        }
        let (tx, _rx) = tokio::sync::mpsc::channel(1);
        let mut terminals = TermManager::new(tx);
        let mut channels = Channels::new(DEVICE, Some(device()));
        let refused = terminals.open_channel(&mut channels, CHANNEL, 80, 24, Some("-l".into()), "");
        assert!(refused.unwrap_err().contains("account name"));
    }

    const DEVICE: &str = "11111111-1111-4111-8111-111111111111";
    const CHANNEL: &str = "22222222-2222-4222-8222-222222222222";
    const B64: base64::engine::GeneralPurpose = base64::engine::general_purpose::STANDARD;

    fn device() -> Arc<DeviceKey> {
        Arc::new(DeviceKey::from_secret([0x42; 32]))
    }

    /// A browser's opening for a terminal of this size and account.
    fn opening(cols: u16, rows: u16, user: Option<&str>) -> (Browser, String) {
        let fields = clear_fields(cols, rows, user);
        let prologue = channel::prologue(DEVICE, CHANNEL, "term.open", &channel::clear(&fields));
        let (browser, message) = Browser::open(device().public(), &prologue, b"");
        (browser, B64.encode(message))
    }

    #[test]
    fn a_terminal_speaks_the_messages_the_browser_speaks() {
        assert_eq!(output_message(b"ok"), [0, b'o', b'k']);
        assert_eq!(exit_message(Some(0), None), b"\x01{\"code\":0}");
        assert_eq!(
            exit_message(None, Some("coupé")),
            "\u{1}{\"error\":\"coupé\"}".as_bytes()
        );
        assert_eq!(exit_message(None, None), b"\x01{}");
        assert_eq!(
            exit_message(None, Some(&"é".repeat(300))).len(),
            1 + 12 + 2 * 255
        );

        let (tx, _rx) = tokio::sync::mpsc::channel(1);
        let terminals = TermManager::new(tx);
        assert_eq!(terminals.apply(CHANNEL, b"\x00ls\n"), Applied::Queued);
        assert_eq!(terminals.apply(CHANNEL, &[1, 0, 120, 0, 40]), Applied::Done);
        for unknown in [&b""[..], &[1, 0, 120, 0], &[1, 0, 120, 0, 40, 0], &[2, 0]] {
            assert_eq!(terminals.apply(CHANNEL, unknown), Applied::Unknown);
        }
    }

    #[test]
    fn an_order_relayed_with_another_account_opens_no_shell() {
        let (tx, _rx) = tokio::sync::mpsc::channel(1);
        let mut terminals = TermManager::new(tx);
        let mut channels = Channels::new(DEVICE, Some(device()));
        // Opened for alice; the order arrives without an account, which on a
        // privileged agent would be a root shell.
        let (_, for_alice) = opening(80, 24, Some("alice"));
        let refused = terminals.open_channel(&mut channels, CHANNEL, 80, 24, None, &for_alice);
        assert!(refused.unwrap_err().contains("clé"));
        assert!(terminals.sessions.is_empty());
    }

    #[tokio::test]
    async fn a_shell_runs_behind_its_channel() {
        let (tx, mut rx) = tokio::sync::mpsc::channel(64);
        let mut terminals = TermManager::new(tx);
        let mut channels = Channels::new(DEVICE, Some(device()));
        let (browser, message) = opening(80, 24, None);
        let fields = clear_fields(80, 24, None);
        let read = channels
            .read(CHANNEL, "term.open", &fields, &message)
            .unwrap();
        let (answer, credits) = channels.accept(CHANNEL, read, b"").unwrap();
        let mut browser = browser.finish(&B64.decode(answer).unwrap()).unwrap();
        // A shell that reads no startup file: the test owes nothing to the account it runs under.
        terminals
            .spawn(
                CHANNEL.into(),
                80,
                24,
                CommandBuilder::new("/bin/sh"),
                credits,
            )
            .unwrap();

        let mut typed = vec![TAG_BYTES];
        typed.extend_from_slice(b"printf 'deveye-%s\\n' ok; exit\n");
        let frame = browser.seal(&typed, false).unwrap();
        let received = channels
            .unseal(CHANNEL, frame.seq, frame.last, &B64.encode(&frame.sealed))
            .unwrap()
            .unwrap();
        assert_eq!(terminals.apply(CHANNEL, &received.plain), Applied::Queued);

        let mut written = false;
        let mut shown = Vec::new();
        let mut read_by_browser = |channels: &mut Channels, plain: &[u8], last: bool| {
            let sealed = channels.seal(CHANNEL, plain, last).unwrap();
            let frame = Frame {
                seq: sealed.seq,
                last: sealed.last,
                sealed: B64.decode(sealed.sealed).unwrap(),
            };
            browser.open(&frame).unwrap()
        };
        loop {
            let event = tokio::time::timeout(std::time::Duration::from_secs(30), rx.recv())
                .await
                .expect("the shell answers in time")
                .expect("the session reports its end");
            match event {
                TermEvent::Output { data, .. } => {
                    let plain = read_by_browser(&mut channels, &output_message(&data), false);
                    assert_eq!(plain[0], TAG_BYTES);
                    shown.extend_from_slice(&plain[1..]);
                    channels.credit(CHANNEL, 1);
                }
                TermEvent::Wrote { .. } => written = true,
                TermEvent::Exit { code, error, .. } => {
                    let last = exit_message(code, error.as_deref());
                    assert_eq!(read_by_browser(&mut channels, &last, true)[0], TAG_EXIT);
                    break;
                }
            }
        }
        assert!(
            written,
            "the writer says when what was typed reached the PTY"
        );
        let shown = String::from_utf8_lossy(&shown);
        assert!(shown.contains("deveye-ok"), "{shown}");
        terminals.close(CHANNEL);
        assert!(channels.close(CHANNEL));
    }
}

//! The channels open in one agent session: what `channel.rs` seals, carried
//! as `chan.data` frames under credits.
//!
//! Each end may send [`WINDOW`] frames, then one more per credit the other
//! grants as it consumes them. This machine refuses a frame the browser was
//! not granted, and produces none it was not granted itself: whatever feeds a
//! channel waits on its [`Credits`] from its own thread, so a slow browser
//! slows the shell down instead of filling a queue.
//!
//! `Channels` is owned by the session loop, like the terminals: a channel
//! dies with its session.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};

use base64::Engine;

use crate::channel::{self, Channel, Frame, Opening};
use crate::device_key::DeviceKey;

/// Frames an end may send before the other grants any (mirrors `CHANNEL_WINDOW`).
pub const WINDOW: u32 = 32;
/// Credits go back this many at a time (mirrors `CHANNEL_CREDIT_BATCH`).
const CREDIT_BATCH: u32 = 8;
/// The most a frame carries, before sealing (mirrors `CHANNEL_FRAME_BYTES`).
pub const FRAME_BYTES: usize = 64 * 1024;
const MAX_CHANNELS: usize = 32;

const B64: base64::engine::GeneralPurpose = base64::engine::general_purpose::STANDARD;

/// The frames a channel's producer may still send. Closed with the channel,
/// which wakes whoever waits on it, for good.
pub struct Credits {
    left: Mutex<u32>,
    wake: Condvar,
    closed: AtomicBool,
}

impl Credits {
    fn new(credits: u32) -> Arc<Self> {
        Arc::new(Self {
            left: Mutex::new(credits),
            wake: Condvar::new(),
            closed: AtomicBool::new(false),
        })
    }

    /// Takes one credit, waiting for it. `false`: the channel is closed.
    pub fn take(&self) -> bool {
        let mut left = self.left.lock().unwrap_or_else(|e| e.into_inner());
        loop {
            if self.closed.load(Ordering::Relaxed) {
                return false;
            }
            if *left > 0 {
                *left -= 1;
                return true;
            }
            left = self.wake.wait(left).unwrap_or_else(|e| e.into_inner());
        }
    }

    /// Raised once the channel is closed: what a long read polls to stop.
    pub fn closed(&self) -> &AtomicBool {
        &self.closed
    }

    /// Never more than the window at once, whatever the browser grants.
    fn add(&self, credits: u32) {
        let mut left = self.left.lock().unwrap_or_else(|e| e.into_inner());
        *left = left.saturating_add(credits).min(WINDOW);
        self.wake.notify_all();
    }

    /// Under the lock, so a `take` about to wait cannot miss it.
    fn close(&self) {
        let _left = self.left.lock().unwrap_or_else(|e| e.into_inner());
        self.closed.store(true, Ordering::Relaxed);
        self.wake.notify_all();
    }
}

struct Open {
    crypto: Channel,
    credits: Arc<Credits>,
    /// Frames the browser may still send.
    allowance: u32,
    /// Frames consumed whose credit has not gone back yet.
    owed: u32,
}

/// A sealed frame, ready for the wire.
#[derive(Debug)]
pub struct Sealed {
    pub seq: u64,
    pub last: bool,
    pub sealed: String,
}

/// What became of a message the browser sealed for whatever sits behind a
/// channel.
#[derive(Debug, PartialEq, Eq)]
pub enum Applied {
    /// Handed to a writer of its own: it says when the message is consumed.
    Queued,
    /// Consumed: its credit goes back now.
    Done,
    /// Not a message this channel expects.
    Unknown,
}

/// What a frame from the browser held.
pub struct Received {
    pub plain: Vec<u8>,
    /// It was the browser's last: nothing more comes from it.
    pub ended: bool,
}

pub struct Channels {
    device_id: String,
    device: Option<Arc<DeviceKey>>,
    open: HashMap<String, Open>,
}

impl Channels {
    pub fn new(device_id: &str, device: Option<Arc<DeviceKey>>) -> Self {
        Self {
            device_id: device_id.to_string(),
            device,
            open: HashMap::new(),
        }
    }

    /// Reads the opening message of an order of `kind`, bound to its `clear`
    /// fields. Nothing is kept: [`Channels::accept`] opens the channel. `Err`
    /// is the reason sent back, for whoever asked to read.
    pub fn read<S: AsRef<str>>(
        &self,
        channel_id: &str,
        kind: &str,
        clear: &[S],
        opening: &str,
    ) -> Result<Opening, String> {
        if self.open.contains_key(channel_id) {
            return Err("Cette session est déjà ouverte sur cette machine.".into());
        }
        if self.open.len() >= MAX_CHANNELS {
            return Err("Trop de sessions ouvertes en même temps sur cette machine.".into());
        }
        let device = self.device.as_ref().ok_or(
            "Cette machine n'a pas de clé d'appareil : son agent n'a pas pu l'écrire dans son dossier.",
        )?;
        let message = B64
            .decode(opening)
            .map_err(|_| "Ouverture de session illisible.".to_string())?;
        let prologue = channel::prologue(&self.device_id, channel_id, kind, &channel::clear(clear));
        channel::read_opening(device, &prologue, &message).map_err(|_| {
            "La session n'a pas été ouverte pour la clé de cette machine, ou sa demande a été modifiée en route : comparez la clé de la machine dans DevEye."
                .to_string()
        })
    }

    /// Opens the channel: the answer to send back, and the credits its
    /// producer waits on.
    pub fn accept(
        &mut self,
        channel_id: &str,
        opening: Opening,
        reply: &[u8],
    ) -> Result<(String, Arc<Credits>), String> {
        let (answer, crypto) = opening
            .accept(reply)
            .map_err(|_| "Ouverture de session refusée.".to_string())?;
        let credits = Credits::new(WINDOW);
        self.open.insert(
            channel_id.to_string(),
            Open {
                crypto,
                credits: credits.clone(),
                allowance: WINDOW,
                owed: 0,
            },
        );
        Ok((B64.encode(answer), credits))
    }

    /// Seals the next frame towards the browser. `None`: the channel is gone,
    /// or already carried its last frame.
    pub fn seal(&mut self, channel_id: &str, plain: &[u8], last: bool) -> Option<Sealed> {
        let frame = self
            .open
            .get_mut(channel_id)?
            .crypto
            .seal(plain, last)
            .ok()?;
        Some(Sealed {
            seq: frame.seq,
            last: frame.last,
            sealed: B64.encode(frame.sealed),
        })
    }

    /// Opens a frame from the browser. `None`: no such channel, the frame is
    /// dropped. `Err`: the channel cannot go on, the caller closes it.
    pub fn unseal(
        &mut self,
        channel_id: &str,
        seq: u64,
        last: bool,
        sealed: &str,
    ) -> Option<Result<Received, &'static str>> {
        let open = self.open.get_mut(channel_id)?;
        if open.allowance == 0 {
            return Some(Err(
                "Le navigateur a envoyé plus que ce qui lui était permis.",
            ));
        }
        open.allowance -= 1;
        let Ok(sealed) = B64.decode(sealed) else {
            return Some(Err("Trame illisible."));
        };
        if sealed.len() > FRAME_BYTES + 16 {
            return Some(Err("Trame trop grande."));
        }
        let opened = open
            .crypto
            .open(&Frame { seq, last, sealed })
            .map(|plain| Received {
                plain,
                ended: open.crypto.ended(),
            })
            .map_err(|_| "Une trame de la session a été perdue ou modifiée en route.");
        Some(opened)
    }

    /// More credits for this machine's frames.
    pub fn credit(&self, channel_id: &str, credits: u32) {
        if let Some(open) = self.open.get(channel_id) {
            open.credits.add(credits);
        }
    }

    /// One frame from the browser was consumed. `Some`: that many credits go
    /// back to it now.
    pub fn consumed(&mut self, channel_id: &str) -> Option<u32> {
        let open = self.open.get_mut(channel_id)?;
        open.owed += 1;
        if open.owed < CREDIT_BATCH {
            return None;
        }
        let granted = std::mem::take(&mut open.owed);
        open.allowance += granted;
        Some(granted)
    }

    /// Forgets a channel and wakes its producer for good. `false`: it was
    /// already gone.
    pub fn close(&mut self, channel_id: &str) -> bool {
        match self.open.remove(channel_id) {
            Some(open) => {
                open.credits.close();
                true
            }
            None => false,
        }
    }
}

impl Drop for Channels {
    fn drop(&mut self) {
        for (_, open) in self.open.drain() {
            open.credits.close();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::channel::testing::Browser;

    const DEVICE: &str = "11111111-1111-4111-8111-111111111111";
    const CHANNEL: &str = "22222222-2222-4222-8222-222222222222";

    fn device() -> Arc<DeviceKey> {
        Arc::new(DeviceKey::from_secret([0x42; 32]))
    }

    /// A browser's opening for `fields`, as base64.
    fn opening(device: &DeviceKey, channel_id: &str, fields: &[&str]) -> (Browser, String) {
        let prologue = channel::prologue(DEVICE, channel_id, "term.open", &channel::clear(fields));
        let (browser, message) = Browser::open(device.public(), &prologue, b"");
        (browser, B64.encode(message))
    }

    /// A channel open on both ends: this machine's table, and the browser.
    fn opened() -> (Channels, Channel, Arc<Credits>) {
        let device = device();
        let mut channels = Channels::new(DEVICE, Some(device.clone()));
        let (browser, message) = opening(&device, CHANNEL, &["80", "24", ""]);
        let read = channels
            .read(CHANNEL, "term.open", &["80", "24", ""], &message)
            .unwrap();
        let (answer, credits) = channels.accept(CHANNEL, read, b"").unwrap();
        let browser = browser.finish(&B64.decode(answer).unwrap()).unwrap();
        (channels, browser, credits)
    }

    fn from_browser(browser: &mut Channel, plain: &[u8], last: bool) -> (u64, bool, String) {
        let frame = browser.seal(plain, last).unwrap();
        (frame.seq, frame.last, B64.encode(frame.sealed))
    }

    #[test]
    fn a_channel_carries_frames_both_ways() {
        let (mut channels, mut browser, _credits) = opened();

        let (seq, last, sealed) = from_browser(&mut browser, b"ls\n", false);
        let received = channels
            .unseal(CHANNEL, seq, last, &sealed)
            .unwrap()
            .unwrap();
        assert_eq!(received.plain, b"ls\n");
        assert!(!received.ended);

        let out = channels.seal(CHANNEL, b"total 0\r\n", false).unwrap();
        let frame = Frame {
            seq: out.seq,
            last: out.last,
            sealed: B64.decode(out.sealed).unwrap(),
        };
        assert_eq!(browser.open(&frame).unwrap(), b"total 0\r\n");

        let (seq, last, sealed) = from_browser(&mut browser, b"", true);
        assert!(
            channels
                .unseal(CHANNEL, seq, last, &sealed)
                .unwrap()
                .unwrap()
                .ended
        );
    }

    #[test]
    fn an_order_whose_fields_were_rewritten_opens_nothing() {
        let device = device();
        let channels = Channels::new(DEVICE, Some(device.clone()));
        let (_, message) = opening(&device, CHANNEL, &["80", "24", "alice"]);
        assert!(channels
            .read(CHANNEL, "term.open", &["80", "24", "alice"], &message)
            .is_ok());
        // The same opening, relayed with the account removed: a root shell.
        for rewritten in [
            ["80", "24", ""],
            ["80", "24", "root"],
            ["81", "24", "alice"],
        ] {
            assert!(channels
                .read(CHANNEL, "term.open", &rewritten, &message)
                .is_err());
        }
        assert!(channels
            .read(CHANNEL, "files.list", &["80", "24", "alice"], &message)
            .is_err());
        assert!(channels
            .read(
                "33333333-3333-4333-8333-333333333333",
                "term.open",
                &["80", "24", "alice"],
                &message
            )
            .is_err());
        // Another machine's table, with another key.
        let other = Channels::new(DEVICE, Some(Arc::new(DeviceKey::from_secret([0x43; 32]))));
        assert!(other
            .read(CHANNEL, "term.open", &["80", "24", "alice"], &message)
            .is_err());
        assert!(Channels::new(DEVICE, None)
            .read(CHANNEL, "term.open", &["80", "24", "alice"], &message)
            .is_err());
        assert!(channels
            .read(
                CHANNEL,
                "term.open",
                &["80", "24", "alice"],
                "pas du base64"
            )
            .is_err());
    }

    #[test]
    fn an_id_already_open_and_a_full_table_are_refused() {
        let (mut channels, _browser, _credits) = opened();
        let device = device();
        let (_, again) = opening(&device, CHANNEL, &["80", "24", ""]);
        assert!(channels
            .read(CHANNEL, "term.open", &["80", "24", ""], &again)
            .is_err());

        for n in 1..MAX_CHANNELS {
            let id = format!("44444444-4444-4444-8444-{n:012}");
            let (_, message) = opening(&device, &id, &[]);
            let read = channels
                .read(&id, "term.open", &[] as &[&str], &message)
                .unwrap();
            channels.accept(&id, read, b"").unwrap();
        }
        let id = "55555555-5555-4555-8555-555555555555";
        let (_, message) = opening(&device, id, &[]);
        assert!(channels
            .read(id, "term.open", &[] as &[&str], &message)
            .is_err());
    }

    #[test]
    fn a_frame_lost_replayed_or_altered_ends_the_channel() {
        let (mut channels, mut browser, _credits) = opened();
        let (seq, last, sealed) = from_browser(&mut browser, b"un", false);
        assert!(channels
            .unseal(CHANNEL, seq, last, &sealed)
            .unwrap()
            .is_ok());
        // The same frame again.
        assert!(channels
            .unseal(CHANNEL, seq, last, &sealed)
            .unwrap()
            .is_err());

        let (mut channels, mut browser, _credits) = opened();
        let _lost = from_browser(&mut browser, b"un", false);
        let (seq, last, sealed) = from_browser(&mut browser, b"deux", false);
        assert!(channels
            .unseal(CHANNEL, seq, last, &sealed)
            .unwrap()
            .is_err());

        let (mut channels, mut browser, _credits) = opened();
        let (seq, _, sealed) = from_browser(&mut browser, b"un", false);
        // Relayed as the last frame: the flag is sealed with it.
        assert!(channels
            .unseal(CHANNEL, seq, true, &sealed)
            .unwrap()
            .is_err());

        assert!(channels.unseal("inconnu", 0, false, &sealed).is_none());
    }

    #[test]
    fn the_browser_sends_no_more_than_it_was_granted() {
        let (mut channels, mut browser, _credits) = opened();
        for _ in 0..WINDOW {
            let (seq, last, sealed) = from_browser(&mut browser, b"x", false);
            assert!(channels
                .unseal(CHANNEL, seq, last, &sealed)
                .unwrap()
                .is_ok());
        }
        let (seq, last, sealed) = from_browser(&mut browser, b"x", false);
        assert!(channels
            .unseal(CHANNEL, seq, last, &sealed)
            .unwrap()
            .is_err());

        // Credits go back in batches, as frames are consumed.
        let (mut channels, mut browser, _credits) = opened();
        for _ in 0..WINDOW {
            let (seq, last, sealed) = from_browser(&mut browser, b"x", false);
            channels
                .unseal(CHANNEL, seq, last, &sealed)
                .unwrap()
                .unwrap();
        }
        let granted: Vec<u32> = (0..CREDIT_BATCH)
            .filter_map(|_| channels.consumed(CHANNEL))
            .collect();
        assert_eq!(granted, vec![CREDIT_BATCH]);
        for _ in 0..CREDIT_BATCH {
            let (seq, last, sealed) = from_browser(&mut browser, b"x", false);
            assert!(channels
                .unseal(CHANNEL, seq, last, &sealed)
                .unwrap()
                .is_ok());
        }
        let (seq, last, sealed) = from_browser(&mut browser, b"x", false);
        assert!(channels
            .unseal(CHANNEL, seq, last, &sealed)
            .unwrap()
            .is_err());
    }

    #[test]
    fn a_producer_waits_for_credits_and_wakes_when_the_channel_closes() {
        let (mut channels, _browser, credits) = opened();
        for _ in 0..WINDOW {
            assert!(credits.take());
        }
        let waiting = {
            let credits = credits.clone();
            std::thread::spawn(move || credits.take())
        };
        channels.credit(CHANNEL, 1);
        assert!(waiting.join().unwrap(), "a credit lets the producer go on");

        let waiting = {
            let credits = credits.clone();
            std::thread::spawn(move || credits.take())
        };
        assert!(!credits.closed().load(Ordering::Relaxed));
        assert!(channels.close(CHANNEL));
        assert!(
            !waiting.join().unwrap(),
            "a closed channel wakes it for good"
        );
        assert!(
            credits.closed().load(Ordering::Relaxed),
            "and tells a long read to stop"
        );
        assert!(!channels.close(CHANNEL));
        assert!(channels.seal(CHANNEL, b"trop tard", false).is_none());

        // Whatever the browser grants, never more than the window at once.
        let (channels, _browser, credits) = opened();
        channels.credit(CHANNEL, 10 * WINDOW);
        for _ in 0..WINDOW {
            assert!(credits.take());
        }
        let waiting = {
            let credits = credits.clone();
            std::thread::spawn(move || credits.take())
        };
        drop(channels);
        assert!(
            !waiting.join().unwrap(),
            "a session that ends closes its channels"
        );
    }
}

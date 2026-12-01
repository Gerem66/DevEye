//! The encrypted channel between a browser and this agent, relayed by a server
//! that cannot read it. `Noise_NK_25519_AESGCM_SHA256`: the browser opens, this
//! machine answers with its device key, and what follows travels as numbered
//! AES-256-GCM frames.
//!
//! The browser speaks the same bytes (`channel.ts` in `@deveye/types/crypto`),
//! and `testdata/channel_vectors.json` holds both sides to them. Noise leaves
//! the one who opens anonymous: who may open a channel is settled by the
//! signed order that carries the opening message, not here. `channels.rs`
//! carries the frames.

use std::fmt;

use curve25519_dalek::montgomery::MontgomeryPoint;
use rand::RngCore;
use ring::{aead, hmac};
use sha2::{Digest, Sha256};

use crate::device_key::DeviceKey;

const PROTOCOL: &[u8] = b"Noise_NK_25519_AESGCM_SHA256";
const LABEL: &[u8] = b"deveye-chan/1";
const KEY_LEN: usize = 32;
const TAG_LEN: usize = 16;
/// The browser counts frames in a JavaScript number: past this one it no
/// longer counts them one by one.
const MAX_SEQ: u64 = (1 << 53) - 1;

#[derive(Debug, PartialEq, Eq)]
pub enum ChannelError {
    /// Not the shape of a handshake message.
    Malformed,
    /// Sealed for another key, over other fields, altered, or out of turn.
    Refused,
    /// This direction already carried its last frame, or refused one.
    Closed,
}

impl fmt::Display for ChannelError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            ChannelError::Malformed => "malformed channel message",
            ChannelError::Refused => "channel message refused",
            ChannelError::Closed => "channel direction closed",
        })
    }
}

impl std::error::Error for ChannelError {}

/// A field with its length before it: no two lists of fields read as the
/// same bytes.
fn push_field(out: &mut Vec<u8>, field: &[u8]) {
    out.extend_from_slice(&(field.len() as u32).to_be_bytes());
    out.extend_from_slice(field);
}

/// The fields of an order that travel in clear, as the handshake binds them:
/// each as text with its length before it, in the order its kind fixes. Built
/// from the values this machine acts on, so a relay that handed it other
/// values than the browser sent makes the handshake fail.
pub fn clear<S: AsRef<str>>(fields: &[S]) -> Vec<u8> {
    let mut out = Vec::new();
    for field in fields {
        push_field(&mut out, field.as_ref().as_bytes());
    }
    out
}

/// What both ends bind the handshake to: the device, the channel, the kind of
/// request (the order that opens it) and its fields that travel in clear
/// ([`clear`]).
pub fn prologue(device_id: &str, channel_id: &str, kind: &str, clear: &[u8]) -> Vec<u8> {
    let mut out = LABEL.to_vec();
    for field in [
        device_id.as_bytes(),
        channel_id.as_bytes(),
        kind.as_bytes(),
        clear,
    ] {
        push_field(&mut out, field);
    }
    out
}

/// AES-GCM as Noise numbers it: four zero bytes, then the counter, big-endian.
fn nonce(counter: u64) -> aead::Nonce {
    let mut bytes = [0u8; aead::NONCE_LEN];
    bytes[4..].copy_from_slice(&counter.to_be_bytes());
    aead::Nonce::assume_unique_for_key(bytes)
}

fn aes(key: &[u8; KEY_LEN]) -> aead::LessSafeKey {
    aead::LessSafeKey::new(aead::UnboundKey::new(&aead::AES_256_GCM, key).expect("32-byte AES key"))
}

/// Noise's HKDF: two outputs chained by HMAC-SHA256 under the chaining key.
fn hkdf2(chaining_key: &[u8; KEY_LEN], ikm: &[u8]) -> ([u8; KEY_LEN], [u8; KEY_LEN]) {
    let temp = hmac::sign(&hmac::Key::new(hmac::HMAC_SHA256, chaining_key), ikm);
    let temp = hmac::Key::new(hmac::HMAC_SHA256, temp.as_ref());
    let first = hmac::sign(&temp, &[1]);
    let second = hmac::sign(&temp, &[first.as_ref(), &[2]].concat());
    (
        first.as_ref().try_into().expect("SHA-256 output"),
        second.as_ref().try_into().expect("SHA-256 output"),
    )
}

/// Noise's symmetric state: the hash of everything said so far, and the key
/// the next payload is sealed under.
struct Symmetric {
    h: [u8; KEY_LEN],
    ck: [u8; KEY_LEN],
    key: Option<aead::LessSafeKey>,
    nonce: u64,
}

impl Symmetric {
    fn start(prologue: &[u8]) -> Self {
        // The protocol name is shorter than a hash: it is the first one,
        // padded with zeros.
        let mut h = [0u8; KEY_LEN];
        h[..PROTOCOL.len()].copy_from_slice(PROTOCOL);
        let mut state = Self {
            h,
            ck: h,
            key: None,
            nonce: 0,
        };
        state.mix_hash(prologue);
        state
    }

    fn mix_hash(&mut self, data: &[u8]) {
        self.h = Sha256::new()
            .chain_update(self.h)
            .chain_update(data)
            .finalize()
            .into();
    }

    fn mix_key(&mut self, ikm: &[u8]) {
        let (ck, key) = hkdf2(&self.ck, ikm);
        self.ck = ck;
        self.key = Some(aes(&key));
        self.nonce = 0;
    }

    fn encrypt_and_hash(&mut self, plain: &[u8]) -> Result<Vec<u8>, ChannelError> {
        let key = self.key.as_ref().ok_or(ChannelError::Malformed)?;
        let mut sealed = plain.to_vec();
        key.seal_in_place_append_tag(nonce(self.nonce), aead::Aad::from(self.h), &mut sealed)
            .map_err(|_| ChannelError::Refused)?;
        self.nonce += 1;
        self.mix_hash(&sealed);
        Ok(sealed)
    }

    fn decrypt_and_hash(&mut self, sealed: &[u8]) -> Result<Vec<u8>, ChannelError> {
        let key = self.key.as_ref().ok_or(ChannelError::Malformed)?;
        let mut buffer = sealed.to_vec();
        let plain = key
            .open_in_place(nonce(self.nonce), aead::Aad::from(self.h), &mut buffer)
            .map_err(|_| ChannelError::Refused)?
            .len();
        buffer.truncate(plain);
        self.nonce += 1;
        self.mix_hash(sealed);
        Ok(buffer)
    }

    /// The two transport keys: what the browser sends under, then what this
    /// machine sends under.
    fn split(&self) -> ([u8; KEY_LEN], [u8; KEY_LEN]) {
        hkdf2(&self.ck, &[])
    }
}

/// A browser's opening message, read and not yet answered.
pub struct Opening {
    state: Symmetric,
    their_ephemeral: [u8; KEY_LEN],
    payload: Vec<u8>,
}

/// What an answer leaves: the message to send back, the hash both ends now
/// share, and the two transport keys.
struct Answer {
    message: Vec<u8>,
    #[cfg(test)]
    binding: [u8; KEY_LEN],
    from_browser: [u8; KEY_LEN],
    to_browser: [u8; KEY_LEN],
}

/// Reads an opening message with this machine's key. Refused when it was
/// sealed for another key, or opened over other fields than `prologue` holds.
pub fn read_opening(
    device: &DeviceKey,
    prologue: &[u8],
    message: &[u8],
) -> Result<Opening, ChannelError> {
    if message.len() < KEY_LEN + TAG_LEN {
        return Err(ChannelError::Malformed);
    }
    let their_ephemeral: [u8; KEY_LEN] = message[..KEY_LEN].try_into().expect("checked length");
    let mut state = Symmetric::start(prologue);
    state.mix_hash(device.public());
    state.mix_hash(&their_ephemeral);
    let shared = device
        .shared_secret(&their_ephemeral)
        .ok_or(ChannelError::Refused)?;
    state.mix_key(&shared);
    let payload = state.decrypt_and_hash(&message[KEY_LEN..])?;
    Ok(Opening {
        state,
        their_ephemeral,
        payload,
    })
}

impl Opening {
    /// What the opening message carried.
    pub fn payload(&self) -> &[u8] {
        &self.payload
    }

    /// Answers: the message to send back, and the channel it opens.
    pub fn accept(self, reply: &[u8]) -> Result<(Vec<u8>, Channel), ChannelError> {
        let mut ephemeral = [0u8; KEY_LEN];
        rand::rngs::OsRng.fill_bytes(&mut ephemeral);
        let answer = self.answer(reply, ephemeral)?;
        let channel = Channel {
            send: Direction::new(&answer.to_browser),
            receive: Direction::new(&answer.from_browser),
            ended: false,
        };
        Ok((answer.message, channel))
    }

    fn answer(mut self, reply: &[u8], ephemeral: [u8; KEY_LEN]) -> Result<Answer, ChannelError> {
        let public = MontgomeryPoint::mul_base_clamped(ephemeral).to_bytes();
        self.state.mix_hash(&public);
        let shared = MontgomeryPoint(self.their_ephemeral)
            .mul_clamped(ephemeral)
            .to_bytes();
        if shared == [0u8; KEY_LEN] {
            return Err(ChannelError::Refused);
        }
        self.state.mix_key(&shared);
        let mut message = public.to_vec();
        message.extend_from_slice(&self.state.encrypt_and_hash(reply)?);
        let (from_browser, to_browser) = self.state.split();
        Ok(Answer {
            message,
            #[cfg(test)]
            binding: self.state.h,
            from_browser,
            to_browser,
        })
    }
}

/// One frame of a channel, as it travels.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Frame {
    /// Its rank in its direction, from 0: in clear, and checked on arrival.
    pub seq: u64,
    /// The last frame of its direction: without one, what arrived was cut short.
    pub last: bool,
    pub sealed: Vec<u8>,
}

struct Direction {
    key: aead::LessSafeKey,
    next: u64,
    closed: bool,
}

impl Direction {
    fn new(key: &[u8; KEY_LEN]) -> Self {
        Self {
            key: aes(key),
            next: 0,
            closed: false,
        }
    }
}

fn flag(last: bool) -> aead::Aad<[u8; 1]> {
    aead::Aad::from([u8::from(last)])
}

pub struct Channel {
    send: Direction,
    receive: Direction,
    ended: bool,
}

impl Channel {
    /// The browser sent its last frame.
    pub fn ended(&self) -> bool {
        self.ended
    }

    /// Seals the next frame towards the browser. `last` closes that direction:
    /// nothing is sealed after.
    pub fn seal(&mut self, plain: &[u8], last: bool) -> Result<Frame, ChannelError> {
        if self.send.closed || self.send.next > MAX_SEQ {
            return Err(ChannelError::Closed);
        }
        let seq = self.send.next;
        let mut sealed = plain.to_vec();
        self.send
            .key
            .seal_in_place_append_tag(nonce(seq), flag(last), &mut sealed)
            .map_err(|_| ChannelError::Refused)?;
        self.send.next += 1;
        self.send.closed = last;
        Ok(Frame { seq, last, sealed })
    }

    /// Opens the next frame from the browser. A frame that is missing, out of
    /// turn or altered is refused, and that direction is then dead: every
    /// later frame is refused too.
    pub fn open(&mut self, frame: &Frame) -> Result<Vec<u8>, ChannelError> {
        if self.receive.closed {
            return Err(ChannelError::Closed);
        }
        // Dead unless this frame proves itself.
        self.receive.closed = true;
        if frame.seq != self.receive.next {
            return Err(ChannelError::Refused);
        }
        let mut buffer = frame.sealed.clone();
        let plain = self
            .receive
            .key
            .open_in_place(nonce(frame.seq), flag(frame.last), &mut buffer)
            .map_err(|_| ChannelError::Refused)?
            .len();
        buffer.truncate(plain);
        self.receive.next += 1;
        self.receive.closed = frame.last;
        self.ended = frame.last;
        Ok(buffer)
    }
}

/// The browser's end, for the tests of whatever rides on a channel: another
/// implementation of Noise runs the handshake, this code seals and opens the
/// frames.
#[cfg(test)]
pub(crate) mod testing {
    use super::*;

    pub(crate) struct Browser(snow::HandshakeState);

    impl Browser {
        /// Opens towards `device_key`: the browser, and its opening message.
        pub(crate) fn open(device_key: &[u8], prologue: &[u8], payload: &[u8]) -> (Self, Vec<u8>) {
            let mut state = snow::Builder::new("Noise_NK_25519_AESGCM_SHA256".parse().unwrap())
                .remote_public_key(device_key)
                .unwrap()
                .prologue(prologue)
                .unwrap()
                .build_initiator()
                .unwrap();
            let mut buffer = vec![0u8; payload.len() + 2 * KEY_LEN + TAG_LEN];
            let written = state.write_message(payload, &mut buffer).unwrap();
            buffer.truncate(written);
            (Self(state), buffer)
        }

        /// Reads the device's answer: `None` when it is not one to this opening.
        pub(crate) fn finish(mut self, answer: &[u8]) -> Option<Channel> {
            let mut buffer = vec![0u8; answer.len()];
            self.0.read_message(answer, &mut buffer).ok()?;
            let (from_browser, to_browser) = self.0.dangerously_get_raw_split();
            Some(Channel {
                send: Direction::new(&from_browser),
                receive: Direction::new(&to_browser),
                ended: false,
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use serde::Deserialize;

    use super::*;

    fn unhex(s: &str) -> Vec<u8> {
        (0..s.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
            .collect()
    }

    fn key(s: &str) -> [u8; KEY_LEN] {
        unhex(s).try_into().unwrap()
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Vector {
        name: String,
        device_id: String,
        channel_id: String,
        kind: String,
        fields: Vec<String>,
        clear: String,
        device_secret: String,
        device_key: String,
        browser_ephemeral: String,
        device_ephemeral: String,
        prologue: String,
        opening: String,
        opening_message: String,
        reply: String,
        reply_message: String,
        binding: String,
        frames: Vec<VectorFrame>,
    }

    #[derive(Deserialize)]
    struct VectorFrame {
        from: String,
        seq: u64,
        last: bool,
        plain: String,
        sealed: String,
    }

    #[derive(Deserialize)]
    struct Terminal {
        cols: u16,
        rows: u16,
        user: Option<String>,
        clear: String,
    }

    #[derive(Deserialize)]
    struct Vectors {
        protocol: String,
        label: String,
        vectors: Vec<Vector>,
        terminals: Vec<Terminal>,
    }

    fn vectors() -> Vectors {
        serde_json::from_str(include_str!("../testdata/channel_vectors.json")).unwrap()
    }

    fn channel_of(answer: Answer) -> Channel {
        Channel {
            send: Direction::new(&answer.to_browser),
            receive: Direction::new(&answer.from_browser),
            ended: false,
        }
    }

    /// The browser's code wrote these vectors (`scripts/gen-channel-vectors.ts`):
    /// this side must read its messages and produce its own, byte for byte.
    #[test]
    fn the_browser_vectors_hold() {
        let all = vectors();
        assert_eq!(all.protocol.as_bytes(), PROTOCOL);
        assert_eq!(all.label.as_bytes(), LABEL);
        assert!(all.vectors.len() >= 3);
        for v in all.vectors {
            let device = DeviceKey::from_secret(key(&v.device_secret));
            assert_eq!(device.public(), &key(&v.device_key), "{}", v.name);
            let fields = clear(&v.fields);
            assert_eq!(fields, unhex(&v.clear), "{}: clear fields", v.name);
            let bound = prologue(&v.device_id, &v.channel_id, &v.kind, &fields);
            assert_eq!(bound, unhex(&v.prologue), "{}: prologue", v.name);

            let opening = read_opening(&device, &bound, &unhex(&v.opening_message)).unwrap();
            assert_eq!(opening.payload(), unhex(&v.opening), "{}: opening", v.name);
            let answer = opening
                .answer(&unhex(&v.reply), key(&v.device_ephemeral))
                .unwrap();
            assert_eq!(answer.message, unhex(&v.reply_message), "{}: reply", v.name);
            assert_eq!(answer.binding, key(&v.binding), "{}: binding", v.name);

            let mut channel = channel_of(answer);
            for f in &v.frames {
                let frame = Frame {
                    seq: f.seq,
                    last: f.last,
                    sealed: unhex(&f.sealed),
                };
                if f.from == "browser" {
                    assert_eq!(channel.open(&frame).unwrap(), unhex(&f.plain), "{}", v.name);
                } else {
                    assert_eq!(
                        channel.seal(&unhex(&f.plain), f.last).unwrap(),
                        frame,
                        "{}",
                        v.name
                    );
                }
            }
            // A browser that fixes another ephemeral key gets another message.
            assert_ne!(v.browser_ephemeral, v.device_ephemeral);
        }
    }

    /// A terminal's clear fields, as the browser derives them from what it asks.
    #[test]
    fn a_terminal_binds_the_fields_the_browser_binds() {
        let all = vectors();
        assert!(all.terminals.len() >= 3);
        for t in all.terminals {
            let fields = crate::terminal::clear_fields(t.cols, t.rows, t.user.as_deref());
            assert_eq!(clear(&fields), unhex(&t.clear), "{}x{}", t.cols, t.rows);
        }
    }

    /// Another implementation of Noise opens, on other primitives: it must
    /// accept this side's answer, and end on the same hash and the same keys.
    #[test]
    fn another_noise_implementation_agrees() {
        let device = DeviceKey::from_secret([0x42; KEY_LEN]);
        let bound = prologue("device", "channel", "term.open", &clear(&["80", "24", ""]));
        let mut browser = snow::Builder::new("Noise_NK_25519_AESGCM_SHA256".parse().unwrap())
            .remote_public_key(device.public())
            .unwrap()
            .prologue(&bound)
            .unwrap()
            .build_initiator()
            .unwrap();
        let mut buffer = [0u8; 1024];
        let written = browser.write_message(b"ouverture", &mut buffer).unwrap();

        let opening = read_opening(&device, &bound, &buffer[..written]).unwrap();
        assert_eq!(opening.payload(), b"ouverture");
        let mut ephemeral = [0u8; KEY_LEN];
        rand::rngs::OsRng.fill_bytes(&mut ephemeral);
        let answer = opening.answer("réponse".as_bytes(), ephemeral).unwrap();

        let read = browser.read_message(&answer.message, &mut buffer).unwrap();
        assert_eq!(&buffer[..read], "réponse".as_bytes());
        assert_eq!(browser.get_handshake_hash(), answer.binding);
        let (from_browser, to_browser) = browser.dangerously_get_raw_split();
        assert_eq!(from_browser, answer.from_browser);
        assert_eq!(to_browser, answer.to_browser);
    }

    /// An opening this side accepts, written by the other implementation.
    fn opened(device: &DeviceKey, bound: &[u8]) -> Vec<u8> {
        let mut browser = snow::Builder::new("Noise_NK_25519_AESGCM_SHA256".parse().unwrap())
            .remote_public_key(device.public())
            .unwrap()
            .prologue(bound)
            .unwrap()
            .build_initiator()
            .unwrap();
        let mut buffer = [0u8; 256];
        let written = browser.write_message(b"", &mut buffer).unwrap();
        buffer[..written].to_vec()
    }

    #[test]
    fn an_opening_for_another_key_or_over_other_fields_is_refused() {
        let device = DeviceKey::from_secret([0x42; KEY_LEN]);
        let bound = prologue("device", "channel", "files.list", &clear(&["/srv"]));
        let message = opened(&device, &bound);
        assert!(read_opening(&device, &bound, &message).is_ok());

        let other = DeviceKey::from_secret([0x43; KEY_LEN]);
        assert_eq!(
            read_opening(&other, &bound, &message).err(),
            Some(ChannelError::Refused)
        );
        let rewritten = prologue("device", "channel", "files.list", &clear(&["/etc"]));
        assert_eq!(
            read_opening(&device, &rewritten, &message).err(),
            Some(ChannelError::Refused)
        );
        assert_eq!(
            read_opening(&device, &bound, &message[..40]).err(),
            Some(ChannelError::Malformed)
        );
        // A key of small order agrees on nothing.
        let mut low = message.clone();
        low[..KEY_LEN].fill(0);
        assert_eq!(
            read_opening(&device, &bound, &low).err(),
            Some(ChannelError::Refused)
        );
    }

    /// Both ends of one channel, this code playing the browser's transport too.
    fn both_ends() -> (Channel, Channel) {
        let device = DeviceKey::from_secret([0x42; KEY_LEN]);
        let bound = prologue("device", "channel", "term.open", b"");
        let opening = read_opening(&device, &bound, &opened(&device, &bound)).unwrap();
        let answer = opening.answer(b"", [0x24; KEY_LEN]).unwrap();
        let browser = Channel {
            send: Direction::new(&answer.from_browser),
            receive: Direction::new(&answer.to_browser),
            ended: false,
        };
        (browser, channel_of(answer))
    }

    #[test]
    fn frames_arrive_whole_in_order_and_once() {
        let (mut browser, mut agent) = both_ends();
        let first = browser.seal(b"un", false).unwrap();
        let second = browser.seal(b"deux", false).unwrap();
        assert_eq!((first.seq, second.seq), (0, 1));
        assert_eq!(agent.open(&first).unwrap(), b"un");
        // Replayed: the direction is dead, the next frame included.
        assert_eq!(agent.open(&first).err(), Some(ChannelError::Refused));
        assert_eq!(agent.open(&second).err(), Some(ChannelError::Closed));

        for tamper in [
            |f: &mut Frame| f.sealed[0] ^= 1,
            |f: &mut Frame| f.last = true,
            |f: &mut Frame| f.seq = 1,
        ] {
            let (mut browser, mut agent) = both_ends();
            let mut frame = browser.seal(b"un", false).unwrap();
            tamper(&mut frame);
            assert_eq!(agent.open(&frame).err(), Some(ChannelError::Refused));
        }
    }

    #[test]
    fn a_stream_cut_short_is_told_from_one_that_ended() {
        let (mut browser, mut agent) = both_ends();
        agent.open(&browser.seal(b"un", false).unwrap()).unwrap();
        assert!(!agent.ended(), "nothing said it was over");
        let last = browser.seal(b"fin", true).unwrap();
        assert_eq!(
            browser.seal(b"encore", false).err(),
            Some(ChannelError::Closed)
        );
        assert_eq!(agent.open(&last).unwrap(), b"fin");
        assert!(agent.ended());
        // The other direction is its own: this machine still answers.
        let back = agent.seal("reçu".as_bytes(), true).unwrap();
        assert_eq!(back.seq, 0);
        assert_eq!(browser.open(&back).unwrap(), "reçu".as_bytes());
        assert_eq!(agent.seal(b"", false).err(), Some(ChannelError::Closed));
    }
}

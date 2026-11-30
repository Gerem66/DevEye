//! This machine's key pair, created when it is linked.
//!
//! The server keeps the public half (the enrollment request, then every
//! `agent.hello`), and what is sealed for this device is sealed for it: today
//! the secret of an end-to-end encrypted CloudSync share. The private half
//! never leaves the machine.

use std::path::Path;
use std::sync::{Arc, OnceLock};

use anyhow::{Context, Result};
use base64::Engine as _;
use curve25519_dalek::montgomery::MontgomeryPoint;
use rand::RngCore;
use sha2::{Digest, Sha256};
use tracing::warn;

const FINGERPRINT_LABEL: &[u8] = b"deveye/device-key/v1";
/// No 0/O or 1/I: a fingerprint is read off a terminal and compared by eye.
const FINGERPRINT_ALPHABET: &[u8; 32] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/// This machine's key pair, read once per process. A machine linked before the
/// key existed gets one here. `None` when it could not be read or written: the
/// hello then goes without a key, the server keeps the one it had, and nothing
/// sealed for this machine can open.
pub fn local() -> Option<Arc<DeviceKey>> {
    static LOCAL: OnceLock<Option<Arc<DeviceKey>>> = OnceLock::new();
    LOCAL
        .get_or_init(|| {
            match DeviceKey::load_or_create(&crate::config::Config::device_key_path()) {
                Ok(key) => Some(Arc::new(key)),
                Err(e) => {
                    warn!(error = %format!("{e:#}"), "device key unavailable: nothing sealed for this machine can open");
                    None
                }
            }
        })
        .clone()
}

/// An X25519 key pair. The private half lives next to the config, readable by
/// the agent's account alone.
pub struct DeviceKey {
    secret: [u8; 32],
    public: [u8; 32],
}

impl DeviceKey {
    /// Reads the key pair, or creates one. A file that is not a key is
    /// replaced: what was sealed for it was unreadable anyway, and the server
    /// learns of the new public key at the next hello.
    pub fn load_or_create(path: &Path) -> Result<Self> {
        match std::fs::read(path) {
            Ok(raw) if raw.len() == 32 => {
                let secret: [u8; 32] = raw.try_into().expect("checked length");
                return Ok(Self::from_secret(secret));
            }
            Ok(_) => warn!(path = %path.display(), "device key unreadable, replaced"),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => {
                return Err(e).with_context(|| format!("lecture de {}", path.display()));
            }
        }
        let mut secret = [0u8; 32];
        rand::rngs::OsRng.fill_bytes(&mut secret);
        if let Some(parent) = path.parent() {
            crate::config::private_dir(parent).ok();
        }
        crate::config::write_private(path, &secret)
            .with_context(|| format!("écriture de {}", path.display()))?;
        Ok(Self::from_secret(secret))
    }

    /// Reads the key pair without ever creating one: for a command that only
    /// shows it. `None` when there is none yet, or when it cannot be read.
    pub fn load(path: &Path) -> Option<Self> {
        let secret: [u8; 32] = std::fs::read(path).ok()?.try_into().ok()?;
        Some(Self::from_secret(secret))
    }

    pub(crate) fn from_secret(secret: [u8; 32]) -> Self {
        let public = MontgomeryPoint::mul_base_clamped(secret).to_bytes();
        Self { secret, public }
    }

    pub fn public(&self) -> &[u8; 32] {
        &self.public
    }

    pub fn public_b64(&self) -> String {
        base64::engine::general_purpose::STANDARD.encode(self.public)
    }

    /// The key as two people compare it, `K7H2-9QXM-4ZPT-RW8N-B3CD`: the first
    /// 100 bits of SHA-256 over a label and the public key. DevEye computes
    /// the same in the browser (`deviceKeyFingerprint` in `@deveye/types`) on
    /// the key it is about to use: the two must read the same.
    pub fn fingerprint(&self) -> String {
        fingerprint_of(&self.public)
    }

    /// X25519 with a peer's public key. `None` for a peer key that yields the
    /// all-zero secret: nothing may be keyed on it.
    pub fn shared_secret(&self, peer: &[u8; 32]) -> Option<[u8; 32]> {
        let shared = MontgomeryPoint(*peer).mul_clamped(self.secret).to_bytes();
        (shared != [0u8; 32]).then_some(shared)
    }
}

fn fingerprint_of(public: &[u8; 32]) -> String {
    let digest = Sha256::new()
        .chain_update(FINGERPRINT_LABEL)
        .chain_update(public)
        .finalize();
    let mut out = String::with_capacity(24);
    for symbol in 0..20 {
        if symbol > 0 && symbol % 4 == 0 {
            out.push('-');
        }
        // Five bits read across a byte boundary, most significant first.
        let bit = symbol * 5;
        let window = u16::from_be_bytes([digest[bit / 8], digest[bit / 8 + 1]]);
        out.push(FINGERPRINT_ALPHABET[usize::from((window >> (11 - bit % 8)) & 31)] as char);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unhex(s: &str) -> [u8; 32] {
        let bytes: Vec<u8> = (0..s.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
            .collect();
        bytes.try_into().unwrap()
    }

    #[test]
    fn x25519_matches_rfc_7748() {
        let alice = DeviceKey::from_secret(unhex(
            "77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a",
        ));
        assert_eq!(
            alice.public(),
            &unhex("8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a")
        );
        let bob_public = unhex("de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f");
        assert_eq!(
            alice.shared_secret(&bob_public),
            Some(unhex(
                "4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742"
            ))
        );
    }

    /// The browser shows the same fingerprints for the same keys: these
    /// vectors are also in `DevEye-Types/src/crypto/deviceKey.test.ts`.
    #[test]
    fn the_fingerprint_is_the_one_the_browser_shows() {
        assert_eq!(
            DeviceKey::from_secret([0x42; 32]).fingerprint(),
            "P3KT-HT88-UHH3-WK24-Q3YP"
        );
        let alice = unhex("8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a");
        assert_eq!(fingerprint_of(&alice), "4SLQ-RSZN-3PF7-VH66-QN7G");
        assert_eq!(fingerprint_of(&[0u8; 32]), "WEQ4-72YN-LEQ4-87SE-8SE5");
    }

    #[test]
    fn showing_a_key_never_creates_one() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("k");
        assert!(DeviceKey::load(&path).is_none());
        assert!(!path.exists());
        let device = DeviceKey::load_or_create(&path).unwrap();
        assert_eq!(
            DeviceKey::load(&path).unwrap().fingerprint(),
            device.fingerprint()
        );
        std::fs::write(&path, b"garbage").unwrap();
        assert!(DeviceKey::load(&path).is_none());
    }

    #[test]
    fn a_peer_key_of_small_order_keys_nothing() {
        let device = DeviceKey::from_secret([0x42; 32]);
        assert_eq!(device.shared_secret(&[0u8; 32]), None);
    }

    #[test]
    fn the_key_pair_persists() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("k");
        let device = DeviceKey::load_or_create(&path).unwrap();
        assert_eq!(std::fs::read(&path).unwrap().len(), 32);
        assert_eq!(
            DeviceKey::load_or_create(&path).unwrap().public_b64(),
            device.public_b64()
        );
        let other = DeviceKey::load_or_create(&dir.path().join("other")).unwrap();
        assert_ne!(other.public_b64(), device.public_b64());
    }

    #[test]
    fn a_file_that_is_not_a_key_is_replaced() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("k");
        std::fs::write(&path, b"garbage").unwrap();
        let device = DeviceKey::load_or_create(&path).unwrap();
        assert_eq!(std::fs::read(&path).unwrap().len(), 32);
        assert_eq!(
            DeviceKey::load_or_create(&path).unwrap().public_b64(),
            device.public_b64()
        );
    }
}

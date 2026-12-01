//! Orders from a browser that stream over their own encrypted channel
//! (`channels.rs`): the file orders (a listing, a usage analysis, a search, a
//! download, an upload) and the log orders (the sources, a query). What the
//! machine reads or writes travels sealed, and the server relays it unread.
//!
//! A file order keeps its path in clear in the signed order, for the policy
//! and the gate, bound to the handshake. A log order shows nothing: the
//! source, the filter and the window of a query are sealed in its opening.
//!
//! A stream is a run of pieces, then its end, always the last frame of its
//! direction (mirrors `streamMessage` in @deveye/types): a stream that never
//! got its end was cut short. Each piece this machine sends takes a credit of
//! its channel first, so a browser that does not keep up slows the read down
//! instead of filling a queue.
//!
//! An upload is written beside its destination and put in place once its
//! stream ended whole: one cut short leaves the destination as it was.

use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::mpsc as std_mpsc;
use std::sync::Arc;

use anyhow::{Context, Result};
use serde::Serialize;
use tokio::sync::mpsc::Sender;

use crate::channels::{Applied, Channels, Credits, FRAME_BYTES};
use crate::logs::LogWindow;
use crate::protocol::{FileMatch, FileSearchFilter, LogQuery};

/// The most bytes of a body one frame carries (mirrors `STREAM_PIECE_BYTES`).
const PIECE_BYTES: usize = FRAME_BYTES - 1;
const TAG_PIECE: u8 = 0;
const TAG_END: u8 = 1;

/// A piece of a body, as the browser reads it.
pub fn piece_message(data: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(1 + data.len());
    out.push(TAG_PIECE);
    out.extend_from_slice(data);
    out
}

/// How a stream ended: the body of its last frame.
pub fn end_message(error: Option<&str>) -> Vec<u8> {
    let mut body = serde_json::Map::new();
    if let Some(error) = error {
        // The browser refuses a longer reason.
        let short: String = error.chars().take(500).collect();
        body.insert("error".into(), short.into());
    }
    let mut out = vec![TAG_END];
    out.extend_from_slice(serde_json::Value::Object(body).to_string().as_bytes());
    out
}

/// What an order streams, for the session loop to seal.
pub enum StreamEvent {
    /// One piece of a body: a credit of its channel was taken for it.
    Piece { channel_id: String, data: Vec<u8> },
    /// The end of the stream: its channel's last frame.
    End {
        channel_id: String,
        error: Option<String>,
    },
    /// One piece of an upload reached the disk.
    Wrote { channel_id: String },
}

/// The file orders that stream something back and expect nothing more.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ReadOrder {
    List,
    Analyze,
    Search,
    Download,
}

impl ReadOrder {
    /// The order's name: what the handshake is bound to.
    fn order(self) -> &'static str {
        match self {
            ReadOrder::List => "files.list",
            ReadOrder::Analyze => "files.analyze",
            ReadOrder::Search => "files.search",
            ReadOrder::Download => "files.download",
        }
    }
}

/// The body a search streams back (mirrors `fileSearchResultSchema`).
#[derive(Serialize)]
struct SearchResult {
    matches: Vec<FileMatch>,
    truncated: bool,
}

enum PutStep {
    Piece(Vec<u8>),
    End,
}

/// What a read order streams, once its opening said what it asks for.
type Work = Box<dyn FnOnce(Outlet) + Send>;

const UNREADABLE_OPENING: &str = "Ouverture de session illisible.";

/// The streams in progress on the channels of one agent session.
pub struct Streams {
    tx: Sender<StreamEvent>,
    /// Channels that stream a result back: nothing more comes from the browser.
    reads: HashSet<String>,
    /// Uploads: where each piece goes. Dropped before its end, an upload
    /// discards what it wrote.
    puts: HashMap<String, std_mpsc::Sender<PutStep>>,
}

impl Streams {
    pub fn new(tx: Sender<StreamEvent>) -> Self {
        Self {
            tx,
            reads: HashSet::new(),
            puts: HashMap::new(),
        }
    }

    pub fn has(&self, channel_id: &str) -> bool {
        self.reads.contains(channel_id) || self.puts.contains_key(channel_id)
    }

    /// Answers a read order: reads its opening message, opens the channel and
    /// starts streaming. `Ok` is the answer to send back; `Err`, the reason
    /// nothing was opened.
    fn open_stream(
        &mut self,
        channels: &mut Channels,
        order: &str,
        clear: &[&str],
        channel_id: &str,
        opening: &str,
        work: impl FnOnce(&[u8]) -> std::result::Result<Work, String>,
    ) -> std::result::Result<String, String> {
        let opening = channels.read(channel_id, order, clear, opening)?;
        let work = work(opening.payload())?;
        let (answer, credits) = channels.accept(channel_id, opening, &[])?;
        self.reads.insert(channel_id.to_string());
        let out = Outlet {
            channel_id: channel_id.to_string(),
            credits,
            tx: self.tx.clone(),
        };
        std::thread::spawn(move || work(out));
        Ok(answer)
    }

    /// Answers a file order that reads `path`.
    pub fn open_read(
        &mut self,
        channels: &mut Channels,
        kind: ReadOrder,
        channel_id: &str,
        path: String,
        opening: &str,
    ) -> std::result::Result<String, String> {
        let clear = path.clone();
        let work = move |payload: &[u8]| {
            // A search's filter is the one thing a file order seals in its opening.
            let filter = match kind {
                ReadOrder::Search => serde_json::from_slice::<FileSearchFilter>(payload)
                    .map_err(|_| "Recherche illisible.".to_string())?,
                _ if payload.is_empty() => FileSearchFilter::default(),
                _ => return Err(UNREADABLE_OPENING.into()),
            };
            let work: Work = Box::new(move |out| match kind {
                ReadOrder::List => out.body(crate::files::list(&path).and_then(json)),
                ReadOrder::Analyze => out.body(crate::files::analyze(&path).and_then(json)),
                ReadOrder::Search => {
                    let found = crate::files::search(&path, &filter);
                    out.body(found.and_then(|(matches, truncated)| {
                        json(SearchResult { matches, truncated })
                    }));
                }
                ReadOrder::Download => out.file(Path::new(&path)),
            });
            Ok(work)
        };
        self.open_stream(
            channels,
            kind.order(),
            &[clear.as_str()],
            channel_id,
            opening,
            work,
        )
    }

    /// Answers a `log.sources`: the logs this machine can read.
    pub fn open_log_sources(
        &mut self,
        channels: &mut Channels,
        channel_id: &str,
        opening: &str,
    ) -> std::result::Result<String, String> {
        let work = |payload: &[u8]| {
            if !payload.is_empty() {
                return Err(UNREADABLE_OPENING.into());
            }
            let work: Work = Box::new(|out| out.body(json(crate::logs::detect_sources())));
            Ok(work)
        };
        self.open_stream(channels, "log.sources", &[], channel_id, opening, work)
    }

    /// Answers a `log.query`, which its opening seals whole. Closing the
    /// channel stops the read: the viewer has moved on.
    pub fn open_log_query(
        &mut self,
        channels: &mut Channels,
        channel_id: &str,
        opening: &str,
    ) -> std::result::Result<String, String> {
        let work = |payload: &[u8]| {
            let query: LogQuery = serde_json::from_slice(payload)
                .map_err(|_| "Interrogation illisible.".to_string())?;
            let work: Work = Box::new(move |out| {
                let window = LogWindow {
                    limit: query
                        .limit
                        .map_or(crate::logs::DEFAULT_LIMIT, |limit| limit as usize),
                    offset: query.offset.unwrap_or(0) as usize,
                    anchor: query.anchor.unwrap_or_default(),
                };
                let filter = query.filter.unwrap_or_default();
                let lines =
                    crate::logs::run_query(&query.source_id, &filter, window, out.credits.closed());
                out.body(lines.and_then(json));
            });
            Ok(work)
        };
        self.open_stream(channels, "log.query", &[], channel_id, opening, work)
    }

    /// Answers a `files.put`: opens the channel and what will take its pieces.
    pub fn open_put(
        &mut self,
        channels: &mut Channels,
        channel_id: &str,
        path: String,
        opening: &str,
    ) -> std::result::Result<String, String> {
        let opening = channels.read(channel_id, "files.put", &[path.as_str()], opening)?;
        if !opening.payload().is_empty() {
            return Err(UNREADABLE_OPENING.into());
        }
        let (answer, credits) = channels.accept(channel_id, opening, &[])?;
        let (steps, incoming) = std_mpsc::channel();
        self.puts.insert(channel_id.to_string(), steps);
        let out = Outlet {
            channel_id: channel_id.to_string(),
            credits,
            tx: self.tx.clone(),
        };
        std::thread::spawn(move || receive_file(PathBuf::from(path), incoming, out));
        Ok(answer)
    }

    /// Applies one message the browser sealed on a stream's channel: a piece
    /// of an upload, or its end, which only its last frame carries.
    pub fn apply(&mut self, channel_id: &str, message: &[u8], last: bool) -> Applied {
        let Some(steps) = self.puts.get(channel_id) else {
            return Applied::Unknown;
        };
        let step = match message.split_first() {
            Some((&TAG_PIECE, data)) if !last => PutStep::Piece(data.to_vec()),
            Some((&TAG_END, _)) if last => PutStep::End,
            _ => return Applied::Unknown,
        };
        // A writer that already gave up has said why: its end is on its way.
        let _ = steps.send(step);
        Applied::Queued
    }

    /// Forgets a channel. An upload that has not ended discards what it wrote.
    pub fn close(&mut self, channel_id: &str) {
        self.reads.remove(channel_id);
        self.puts.remove(channel_id);
    }
}

fn json<T: Serialize>(value: T) -> Result<Vec<u8>> {
    serde_json::to_vec(&value).context("sérialisation")
}

/// Where an order sends what it streams: the session loop, which seals it.
struct Outlet {
    channel_id: String,
    credits: Arc<Credits>,
    tx: Sender<StreamEvent>,
}

impl Outlet {
    /// One piece, under one credit. `false`: the channel is gone.
    fn piece(&self, data: Vec<u8>) -> bool {
        self.credits.take()
            && self
                .tx
                .blocking_send(StreamEvent::Piece {
                    channel_id: self.channel_id.clone(),
                    data,
                })
                .is_ok()
    }

    fn end(&self, error: Option<String>) {
        if self.credits.take() {
            let _ = self.tx.blocking_send(StreamEvent::End {
                channel_id: self.channel_id.clone(),
                error,
            });
        }
    }

    /// A whole body, cut into pieces, then its end.
    fn body(&self, body: Result<Vec<u8>>) {
        match body {
            Ok(bytes) => {
                for piece in bytes.chunks(PIECE_BYTES) {
                    if !self.piece(piece.to_vec()) {
                        return;
                    }
                }
                self.end(None);
            }
            Err(e) => self.end(Some(format!("{e:#}"))),
        }
    }

    /// A file as it is, or a directory as a `.tar.gz` built on the fly:
    /// nothing is written to this machine's disk.
    fn file(&self, path: &Path) {
        let sent = match std::fs::metadata(path) {
            Ok(meta) if meta.is_dir() => self.directory(path),
            Ok(_) => self.plain_file(path),
            Err(e) => Err(e.into()),
        };
        match sent {
            Ok(true) => self.end(None),
            // The channel closed under the read: nobody is left to tell.
            Ok(false) => {}
            Err(e) => self.end(Some(format!("{e:#}"))),
        }
    }

    fn plain_file(&self, path: &Path) -> Result<bool> {
        let mut file = std::fs::File::open(path)?;
        let mut buf = vec![0u8; PIECE_BYTES];
        loop {
            let n = file.read(&mut buf)?;
            if n == 0 {
                return Ok(true);
            }
            if !self.piece(buf[..n].to_vec()) {
                return Ok(false);
            }
        }
    }

    fn directory(&self, path: &Path) -> Result<bool> {
        let sink = PieceSink {
            out: self,
            buf: Vec::with_capacity(PIECE_BYTES),
        };
        match crate::files::archive_dir(path, sink) {
            Ok(sink) => Ok(sink.buf.is_empty() || self.piece(sink.buf)),
            // The walk stopped because the channel closed, not because it failed.
            Err(_) if self.credits.closed().load(Ordering::Relaxed) => Ok(false),
            Err(e) => Err(e),
        }
    }
}

/// `Write` sink that cuts an archive into pieces as it is built: the walk
/// waits on the channel's credits instead of piling the archive up in memory.
struct PieceSink<'a> {
    out: &'a Outlet,
    buf: Vec<u8>,
}

impl Write for PieceSink<'_> {
    fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
        self.buf.extend_from_slice(data);
        while self.buf.len() >= PIECE_BYTES {
            let rest = self.buf.split_off(PIECE_BYTES);
            let piece = std::mem::replace(&mut self.buf, rest);
            if !self.out.piece(piece) {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::BrokenPipe,
                    "session fermée",
                ));
            }
        }
        Ok(data.len())
    }

    /// Pieces are cut by size, not by flush: the tail goes out once the
    /// archive is complete.
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// Where an upload is written until its stream ends whole.
fn part_path(dest: &Path) -> PathBuf {
    let name = dest.file_name().unwrap_or_default().to_string_lossy();
    dest.with_file_name(format!(".{name}.deveye-part"))
}

/// Takes the pieces of an upload, then says how it went. Without its end
/// (the channel closed, the stream was cut), what was written is discarded.
fn receive_file(dest: PathBuf, incoming: std_mpsc::Receiver<PutStep>, out: Outlet) {
    let part = part_path(&dest);
    let written = (|| -> Result<bool> {
        let mut file = std::fs::File::create(&part)
            .with_context(|| format!("création de {}", dest.display()))?;
        loop {
            match incoming.recv() {
                Ok(PutStep::Piece(data)) => {
                    file.write_all(&data)
                        .with_context(|| format!("écriture de {}", dest.display()))?;
                    let wrote = StreamEvent::Wrote {
                        channel_id: out.channel_id.clone(),
                    };
                    if out.tx.blocking_send(wrote).is_err() {
                        return Ok(false);
                    }
                }
                Ok(PutStep::End) => {
                    file.flush()?;
                    drop(file);
                    put_in_place(&part, &dest)?;
                    return Ok(true);
                }
                Err(_) => return Ok(false),
            }
        }
    })();
    if !matches!(written, Ok(true)) {
        let _ = std::fs::remove_file(&part);
    }
    match written {
        Ok(true) => out.end(None),
        Ok(false) => {}
        Err(e) => out.end(Some(format!("{e:#}"))),
    }
}

/// Puts a finished upload at its destination. A file it replaces keeps its
/// owner and its mode; a new one takes the owner of its folder.
fn put_in_place(part: &Path, dest: &Path) -> Result<()> {
    match std::fs::metadata(dest) {
        Ok(existing) if existing.is_dir() => {
            anyhow::bail!("{} est un dossier", dest.display());
        }
        Ok(existing) => {
            let _ = std::fs::set_permissions(part, existing.permissions());
            crate::ownership::adopt_owner(dest, part);
        }
        Err(_) => crate::ownership::adopt_from_parent(part),
    }
    std::fs::rename(part, dest).with_context(|| format!("écriture de {}", dest.display()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine;

    use crate::channel::{self, testing::Browser, Channel, Frame};
    use crate::device_key::DeviceKey;

    const DEVICE: &str = "11111111-1111-4111-8111-111111111111";
    const CHANNEL: &str = "22222222-2222-4222-8222-222222222222";
    const B64: base64::engine::GeneralPurpose = base64::engine::general_purpose::STANDARD;

    fn device() -> Arc<DeviceKey> {
        Arc::new(DeviceKey::from_secret([0x42; 32]))
    }

    /// One agent session, as far as streams go.
    struct Session {
        channels: Channels,
        streams: Streams,
        events: tokio::sync::mpsc::Receiver<StreamEvent>,
    }

    fn session() -> Session {
        let (tx, events) = tokio::sync::mpsc::channel(64);
        Session {
            channels: Channels::new(DEVICE, Some(device())),
            streams: Streams::new(tx),
            events,
        }
    }

    /// A browser's opening for an order, its payload sealed.
    fn opening_of(order: &str, clear: &[&str], payload: &[u8]) -> (Browser, String) {
        let prologue = channel::prologue(DEVICE, CHANNEL, order, &channel::clear(clear));
        let (browser, message) = Browser::open(device().public(), &prologue, payload);
        (browser, B64.encode(message))
    }

    /// A browser's opening for a file order on `path`.
    fn opening(order: &str, path: &str, payload: &[u8]) -> (Browser, String) {
        opening_of(order, &[path], payload)
    }

    impl Session {
        fn read(&mut self, kind: ReadOrder, path: &str, payload: &[u8]) -> Channel {
            let (browser, message) = opening(kind.order(), path, payload);
            let answer = self
                .streams
                .open_read(&mut self.channels, kind, CHANNEL, path.into(), &message)
                .unwrap();
            browser.finish(&B64.decode(answer).unwrap()).unwrap()
        }

        /// What the order streams, as the browser opens it: the body, and its end.
        async fn stream(&mut self, browser: &mut Channel) -> (Vec<u8>, Option<String>) {
            let mut body = Vec::new();
            loop {
                let event =
                    tokio::time::timeout(std::time::Duration::from_secs(20), self.events.recv())
                        .await
                        .expect("the order answers in time")
                        .expect("the order says how it ended");
                let (plain, last) = match event {
                    StreamEvent::Piece { data, .. } => (piece_message(&data), false),
                    StreamEvent::End { error, .. } => (end_message(error.as_deref()), true),
                    StreamEvent::Wrote { .. } => continue,
                };
                let sealed = self.channels.seal(CHANNEL, &plain, last).unwrap();
                let opened = browser
                    .open(&Frame {
                        seq: sealed.seq,
                        last: sealed.last,
                        sealed: B64.decode(sealed.sealed).unwrap(),
                    })
                    .unwrap();
                self.channels.credit(CHANNEL, 1);
                if !last {
                    assert_eq!(opened[0], TAG_PIECE);
                    body.extend_from_slice(&opened[1..]);
                    continue;
                }
                assert_eq!(opened[0], TAG_END);
                let end: serde_json::Value = serde_json::from_slice(&opened[1..]).unwrap();
                return (body, end["error"].as_str().map(str::to_string));
            }
        }

        /// Sends one message of an upload the way the session loop applies it.
        fn upload(&mut self, browser: &mut Channel, plain: &[u8], last: bool) -> Applied {
            let frame = browser.seal(plain, last).unwrap();
            let received = self
                .channels
                .unseal(CHANNEL, frame.seq, frame.last, &B64.encode(&frame.sealed))
                .unwrap()
                .unwrap();
            self.streams.apply(CHANNEL, &received.plain, received.ended)
        }
    }

    #[test]
    fn a_stream_speaks_the_messages_the_browser_speaks() {
        assert_eq!(piece_message(b"ab"), [0, b'a', b'b']);
        assert_eq!(end_message(None), b"\x01{}");
        assert_eq!(end_message(Some("non")), b"\x01{\"error\":\"non\"}");
        assert_eq!(end_message(Some(&"é".repeat(600))).len(), 1 + 12 + 2 * 500);
    }

    #[tokio::test]
    async fn a_listing_and_a_search_stream_back_sealed() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("notes.txt"), "le mot de passe est ici").unwrap();
        std::fs::create_dir(dir.path().join("sous-dossier")).unwrap();
        let path = dir.path().to_str().unwrap();

        let mut s = session();
        let mut browser = s.read(ReadOrder::List, path, b"");
        let (body, error) = s.stream(&mut browser).await;
        assert_eq!(error, None);
        let listing: serde_json::Value = serde_json::from_slice(&body).unwrap();
        let names: Vec<&str> = listing["entries"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| e["name"].as_str().unwrap())
            .collect();
        assert_eq!(names, ["sous-dossier", "notes.txt"]);

        // The filter is the opening's sealed payload: the relay never sees it.
        let mut s = session();
        let filter = br#"{"field":"content","query":"mot de passe"}"#;
        let mut browser = s.read(ReadOrder::Search, path, filter);
        let (body, error) = s.stream(&mut browser).await;
        assert_eq!(error, None);
        let found: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(found["matches"].as_array().unwrap().len(), 1);
        assert_eq!(found["matches"][0]["name"], "notes.txt");
        assert_eq!(found["truncated"], false);

        let mut s = session();
        let mut browser = s.read(ReadOrder::Analyze, path, b"");
        let (body, error) = s.stream(&mut browser).await;
        assert_eq!(error, None);
        assert!(serde_json::from_slice::<serde_json::Value>(&body)
            .unwrap()
            .is_array());
    }

    #[tokio::test]
    async fn a_download_streams_the_file_whole_and_a_folder_as_an_archive() {
        let dir = tempfile::tempdir().unwrap();
        let big: Vec<u8> = (0..3 * PIECE_BYTES + 17)
            .map(|i| (i * 31 % 251) as u8)
            .collect();
        std::fs::write(dir.path().join("gros.bin"), &big).unwrap();

        let mut s = session();
        let mut browser = s.read(
            ReadOrder::Download,
            dir.path().join("gros.bin").to_str().unwrap(),
            b"",
        );
        let (body, error) = s.stream(&mut browser).await;
        assert_eq!(error, None);
        assert!(body == big, "the file arrives whole and in order");

        let mut s = session();
        let mut browser = s.read(ReadOrder::Download, dir.path().to_str().unwrap(), b"");
        let (body, error) = s.stream(&mut browser).await;
        assert_eq!(error, None);
        assert_eq!(&body[..2], [0x1f, 0x8b], "a folder comes as a gzip archive");

        let mut s = session();
        let missing = dir.path().join("absent");
        let mut browser = s.read(ReadOrder::Download, missing.to_str().unwrap(), b"");
        let (body, error) = s.stream(&mut browser).await;
        assert!(body.is_empty());
        assert!(
            error.is_some(),
            "what could not be read is said in the sealed end"
        );
    }

    #[test]
    fn an_order_relayed_with_another_path_or_another_kind_opens_nothing() {
        let mut s = session();
        let (_, for_etc) = opening("files.list", "/etc", b"");
        for (kind, path) in [(ReadOrder::List, "/root"), (ReadOrder::Download, "/etc")] {
            let refused =
                s.streams
                    .open_read(&mut s.channels, kind, CHANNEL, path.into(), &for_etc);
            assert!(refused.unwrap_err().contains("clé"));
        }
        assert!(s
            .streams
            .open_put(&mut s.channels, CHANNEL, "/etc".into(), &for_etc)
            .is_err());
        // A read order seals nothing in its opening, a search seals a filter.
        let (_, with_payload) = opening("files.list", "/etc", b"{}");
        assert!(s
            .streams
            .open_read(
                &mut s.channels,
                ReadOrder::List,
                CHANNEL,
                "/etc".into(),
                &with_payload
            )
            .is_err());
        let (_, no_filter) = opening("files.search", "/etc", b"pas du json");
        assert!(s
            .streams
            .open_read(
                &mut s.channels,
                ReadOrder::Search,
                CHANNEL,
                "/etc".into(),
                &no_filter
            )
            .is_err());
        assert!(!s.streams.has(CHANNEL));
    }

    impl Session {
        fn logs(&mut self, order: &str, payload: &[u8]) -> std::result::Result<Channel, String> {
            let (browser, message) = opening_of(order, &[], payload);
            let answer = match order {
                "log.sources" => {
                    self.streams
                        .open_log_sources(&mut self.channels, CHANNEL, &message)
                }
                _ => self
                    .streams
                    .open_log_query(&mut self.channels, CHANNEL, &message),
            }?;
            Ok(browser.finish(&B64.decode(answer).unwrap()).unwrap())
        }
    }

    #[tokio::test]
    async fn log_orders_stream_back_sealed_what_their_opening_asked() {
        let mut s = session();
        let mut browser = s.logs("log.sources", b"").unwrap();
        let (body, error) = s.stream(&mut browser).await;
        assert_eq!(error, None);
        assert!(serde_json::from_slice::<serde_json::Value>(&body)
            .unwrap()
            .is_array());

        // The query is the opening's sealed payload: the relay never sees it.
        // A source this machine does not have is named in the sealed end.
        let mut s = session();
        let query = br#"{"sourceId":"file:/etc/shadow","filter":{"search":"root"},"limit":10,"anchor":"oldest"}"#;
        let mut browser = s.logs("log.query", query).unwrap();
        let (body, error) = s.stream(&mut browser).await;
        assert!(body.is_empty());
        assert!(error.unwrap().contains("file:/etc/shadow"));
    }

    #[test]
    fn a_log_order_with_another_opening_opens_nothing() {
        let mut s = session();
        assert!(s.logs("log.query", b"pas du json").is_err());
        assert!(s.logs("log.query", br#"{"filter":{}}"#).is_err());
        assert!(s.logs("log.sources", b"{}").is_err());
        // An opening written for one order does not open the other.
        let (_, for_sources) = opening_of("log.sources", &[], b"");
        let refused = s
            .streams
            .open_log_query(&mut s.channels, CHANNEL, &for_sources);
        assert!(refused.unwrap_err().contains("clé"));
        assert!(!s.streams.has(CHANNEL));
    }

    #[tokio::test]
    async fn an_upload_lands_whole_and_one_cut_short_leaves_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("envoi.bin");
        std::fs::write(&dest, "ce qui était là").unwrap();
        let path = dest.to_str().unwrap();
        let content: Vec<u8> = (0..2 * PIECE_BYTES + 5).map(|i| (i % 253) as u8).collect();

        // Cut short: the channel closes before the end of the stream.
        let mut s = session();
        let (browser, message) = opening("files.put", path, b"");
        let answer = s
            .streams
            .open_put(&mut s.channels, CHANNEL, path.into(), &message)
            .unwrap();
        let mut browser = browser.finish(&B64.decode(answer).unwrap()).unwrap();
        let first = piece_message(&content[..PIECE_BYTES]);
        assert_eq!(s.upload(&mut browser, &first, false), Applied::Queued);
        assert!(matches!(
            s.events.recv().await,
            Some(StreamEvent::Wrote { .. })
        ));
        s.streams.close(CHANNEL);
        s.channels.close(CHANNEL);
        for _ in 0..200 {
            if !part_path(&dest).exists() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        assert!(
            !part_path(&dest).exists(),
            "nothing is left beside the file"
        );
        assert_eq!(std::fs::read(&dest).unwrap(), "ce qui était là".as_bytes());

        // Whole: the pieces, then the end in the browser's last frame.
        let mut s = session();
        let (browser, message) = opening("files.put", path, b"");
        let answer = s
            .streams
            .open_put(&mut s.channels, CHANNEL, path.into(), &message)
            .unwrap();
        let mut browser = browser.finish(&B64.decode(answer).unwrap()).unwrap();
        for piece in content.chunks(PIECE_BYTES) {
            let message = piece_message(piece);
            assert_eq!(s.upload(&mut browser, &message, false), Applied::Queued);
        }
        // A read channel takes nothing, and an end is only the last frame's.
        assert_eq!(
            s.streams.apply("un-autre", &piece_message(b"x"), false),
            Applied::Unknown
        );
        assert_eq!(
            s.streams.apply(CHANNEL, &end_message(None), false),
            Applied::Unknown
        );
        assert_eq!(
            s.streams.apply(CHANNEL, &piece_message(b"x"), true),
            Applied::Unknown
        );
        assert_eq!(
            s.upload(&mut browser, &end_message(None), true),
            Applied::Queued
        );
        let (body, error) = s.stream(&mut browser).await;
        assert!(body.is_empty());
        assert_eq!(error, None);
        assert!(std::fs::read(&dest).unwrap() == content);
        assert!(!part_path(&dest).exists());

        // A destination that cannot be written says so in its sealed end.
        let mut s = session();
        let nowhere = dir.path().join("absent").join("x.bin");
        let (browser, message) = opening("files.put", nowhere.to_str().unwrap(), b"");
        let answer = s
            .streams
            .open_put(
                &mut s.channels,
                CHANNEL,
                nowhere.to_str().unwrap().into(),
                &message,
            )
            .unwrap();
        let mut browser = browser.finish(&B64.decode(answer).unwrap()).unwrap();
        let (_, error) = s.stream(&mut browser).await;
        assert!(error.is_some());
    }
}

//! Optional benchmark of the actual stdio exchange. Never retain wire data.
use super::json_lines::parse_record;
use serde::Serialize;
use serde_json::Value;
use std::{
    cell::{Cell, RefCell},
    io::Write,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering::Relaxed},
    },
    time::Instant,
};

#[derive(Serialize)]
struct Sample {
    start: usize,
    request: u64,
    exchange_ns: u64,
    encode_ns: u64,
    decode_ns: u64,
    outbound_ns: u64,
    inbound_ns: u64,
    transit_ns: u64,
}

// Only one request can be in flight. The writer records before sending
// bytes, the reader before delivering the reply. The VM reads their stamps
// after both channel receipts, before it can queue another write.
pub(super) struct Clock {
    origin: Instant,
    writing: AtomicU64,
    decoding: AtomicU64,
    decoded: AtomicU64,
    sending: AtomicU64,
}

impl Clock {
    fn stamp(&self, at: Instant) -> u64 {
        at.duration_since(self.origin).as_nanos() as u64
    }

    pub(super) fn writing(&self) {
        self.writing.store(self.stamp(Instant::now()), Relaxed);
    }

    pub(super) fn decode(&self, bytes: &[u8]) -> Result<Value, String> {
        let started = Instant::now();
        let value = parse_record(bytes)?;
        let ended = Instant::now();
        self.decoding.store(self.stamp(started), Relaxed);
        self.decoded.store(self.stamp(ended), Relaxed);
        Ok(value)
    }

    pub(super) fn sending(&self) {
        self.sending.store(self.stamp(Instant::now()), Relaxed);
    }
}

pub(super) struct Probe {
    pub(super) clock: Arc<Clock>,
    start: Cell<usize>,
    encoding: Cell<(Instant, Instant)>,
    samples: RefCell<Vec<Sample>>,
}

impl Probe {
    pub(super) fn new() -> Self {
        let origin = Instant::now();
        Self {
            clock: Arc::new(Clock {
                origin,
                writing: AtomicU64::new(0),
                decoding: AtomicU64::new(0),
                decoded: AtomicU64::new(0),
                sending: AtomicU64::new(0),
            }),
            start: Cell::new(0),
            encoding: Cell::new((origin, origin)),
            // The two inventory workloads issue at most two requests per start.
            samples: RefCell::new(Vec::with_capacity(128)),
        }
    }

    pub(super) fn start(&self) {
        self.start.set(self.start.get() + 1);
    }

    pub(super) fn encoded(&self, at: Instant) {
        self.encoding.set((at, Instant::now()));
    }

    pub(super) fn record(
        &self,
        began: Instant,
        received: Instant,
        request: u64,
    ) -> Result<(), String> {
        let end = Instant::now();
        let c = &self.clock;
        let (encoding, encoded) = self.encoding.get();
        let [began, encoding, encoded, received, end] =
            [began, encoding, encoded, received, end].map(|time| c.stamp(time));
        let writing = c.writing.load(Relaxed);
        let decoding = c.decoding.load(Relaxed);
        let decoded = c.decoded.load(Relaxed);
        let sending = c.sending.load(Relaxed);
        if ![
            began, encoding, encoded, writing, decoding, decoded, sending, received, end,
        ]
        .is_sorted()
        {
            return Err("inconsistent worker exchange clock".into());
        }
        self.samples.borrow_mut().push(Sample {
            start: self.start.get(),
            request,
            exchange_ns: end - began,
            encode_ns: encoded - encoding,
            decode_ns: decoded - decoding,
            outbound_ns: writing - encoded,
            inbound_ns: received - sending,
            transit_ns: decoding - writing,
        });
        Ok(())
    }

    pub(super) fn emit(&self) -> Result<(), String> {
        let json = serde_json::to_string(&*self.samples.borrow())
            .map_err(|_| "exchange sample encoding failed")?;
        writeln!(std::io::stderr().lock(), "LESE_EXCHANGE {json}")
            .map_err(|_| "exchange sample output failed".into())
    }
}

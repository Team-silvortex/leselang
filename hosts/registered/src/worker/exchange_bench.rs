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

pub(super) enum Mode {
    Effects,
    Invocations,
}

#[derive(Serialize)]
struct Task {
    start: usize,
    start_decode_ns: u64,
    start_handoff_ns: u64,
    local_ns: u64,
    report_handoff_ns: u64,
}

#[derive(Serialize)]
struct Invocations<'a> {
    tasks: &'a [Task],
    effects: &'a [Sample],
}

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

// One request can be in flight. Output records before sending the frame or
// its queued suffix. The reader records before delivering the reply. The VM
// reads both stamps after the write and reply, before the next request.
pub(super) struct Clock {
    pub(super) invocations: bool,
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
    admitted: Cell<(u64, u64, u64)>,
    tasks: RefCell<Vec<Task>>,
    encoding: Cell<(Instant, Instant)>,
    samples: RefCell<Vec<Sample>>,
}

impl Probe {
    pub(super) fn new(mode: Mode) -> Self {
        let invocations = matches!(mode, Mode::Invocations);
        let origin = Instant::now();
        Self {
            clock: Arc::new(Clock {
                invocations,
                origin,
                writing: AtomicU64::new(0),
                decoding: AtomicU64::new(0),
                decoded: AtomicU64::new(0),
                sending: AtomicU64::new(0),
            }),
            start: Cell::new(0),
            admitted: Cell::new((0, 0, 0)),
            tasks: RefCell::new(Vec::with_capacity(if invocations { 64 } else { 0 })),
            encoding: Cell::new((origin, origin)),
            // The two inventory workloads issue at most two requests per start.
            samples: RefCell::new(Vec::with_capacity(128)),
        }
    }

    pub(super) fn start(&self) -> Result<(), String> {
        self.start.set(self.start.get() + 1);
        if self.clock.invocations {
            // Save these now. The next reply will reuse the reader stamps.
            let c = &self.clock;
            let admitted = c.stamp(Instant::now());
            let decoding = c.decoding.load(Relaxed);
            let sent = c.sending.load(Relaxed);
            if !(decoding <= sent && sent <= admitted) {
                return Err("inconsistent worker start clock".into());
            }
            self.admitted.set((decoding, sent, admitted));
        }
        Ok(())
    }

    pub(super) fn report(&self, queued: Instant) -> Result<(), String> {
        let (decoding, sent, admitted) = self.admitted.get();
        let queued = self.clock.stamp(queued);
        let writing = self.clock.writing.load(Relaxed);
        if !(admitted <= queued && queued <= writing) {
            return Err("inconsistent worker report clock".into());
        }
        self.tasks.borrow_mut().push(Task {
            start: self.start.get(),
            start_decode_ns: sent - decoding,
            start_handoff_ns: admitted - sent,
            local_ns: queued - admitted,
            report_handoff_ns: writing - queued,
        });
        Ok(())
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
        let effects = self.samples.borrow();
        let (label, payload) = if self.clock.invocations {
            (
                "LESE_INVOCATION",
                serde_json::to_string(&Invocations {
                    tasks: &self.tasks.borrow(),
                    effects: &effects,
                }),
            )
        } else {
            ("LESE_EXCHANGE", serde_json::to_string(&*effects))
        };
        let json = payload.map_err(|_| "exchange sample encoding failed")?;
        writeln!(std::io::stderr().lock(), "{label} {json}")
            .map_err(|_| "exchange sample output failed".into())
    }
}

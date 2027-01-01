//! A single owner reads starts and replies. Both paths use the same framing,
//! correlation and retirement rules.
use super::{Incoming, Pending, WIRE_LIMIT, deliver, output, read_record, reuse};
use std::{
    io::{self, BufRead, BufReader},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc::{Receiver, SyncSender, sync_channel},
    },
    time::Duration,
};

#[cfg(any(target_os = "linux", target_os = "macos"))]
mod local;

pub(super) struct Input {
    queued: Receiver<Incoming>,
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    direct: std::cell::RefCell<Option<local::Direct>>,
}

struct Reader {
    first: bool,
    restart: Option<Arc<AtomicBool>>,
    live: Arc<AtomicBool>,
    pending: Arc<Mutex<Option<Pending>>>,
    replies: Arc<SyncSender<Incoming>>,
    #[cfg(feature = "bench-exchange")]
    clock: Option<Arc<super::exchange_bench::Clock>>,
}

pub(super) fn open(
    restart: Option<Arc<AtomicBool>>,
    live: Arc<AtomicBool>,
    pending: Arc<Mutex<Option<Pending>>>,
    #[cfg(feature = "bench-exchange")] clock: Option<Arc<super::exchange_bench::Clock>>,
) -> (Input, output::Output) {
    let (sender, queued) = sync_channel(1);
    let replies = Arc::new(sender);
    let outgoing = output::stdout(
        Arc::downgrade(&replies),
        #[cfg(feature = "bench-exchange")]
        clock.clone(),
    );
    let reader = Reader {
        first: true,
        restart,
        live,
        pending,
        replies,
        #[cfg(feature = "bench-exchange")]
        clock,
    };
    let incoming = Input {
        queued,
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        direct: std::cell::RefCell::new(None),
    };
    let stdin = io::stdin();
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    if reader.restart.is_some() && !outgoing.uses_queue() && local::supported(&stdin) {
        incoming
            .direct
            .replace(Some(local::Direct::new(reader, stdin)));
        return (incoming, outgoing);
    }
    reader.spawn(BufReader::new(stdin));
    (incoming, outgoing)
}

impl Reader {
    fn next(&mut self, input: &mut impl BufRead) -> Incoming {
        let record = if self.first {
            self.first = false;
            reuse::read_start(
                input,
                #[cfg(feature = "bench-exchange")]
                self.clock.as_deref(),
            )
            .map(Some)
        } else if let Some(restart) = &self.restart {
            reuse::read_next(
                input,
                restart,
                &self.pending,
                #[cfg(feature = "bench-exchange")]
                self.clock.as_deref(),
            )
        } else {
            read_record(input, WIRE_LIMIT)
                .and_then(|value| deliver(&self.pending, value))
                .map(Some)
        };
        if record.is_err() {
            self.live.store(false, Ordering::Release);
        }
        #[cfg(feature = "bench-exchange")]
        if let Some(clock) = &self.clock {
            clock.sending();
        }
        record
    }

    fn spawn(mut self, mut input: impl BufRead + Send + 'static) {
        std::thread::spawn(move || {
            while self.live.load(Ordering::Acquire) {
                let record = self.next(&mut input);
                let last = !matches!(record, Ok(Some(_)));
                if self.replies.try_send(record).is_err() {
                    self.live.store(false, Ordering::Release);
                    break;
                }
                if last {
                    break;
                }
            }
        });
    }
}

impl Input {
    #[cfg(all(test, any(target_os = "linux", target_os = "macos")))]
    pub(super) fn reads_directly(&self) -> bool {
        self.direct.borrow().is_some()
    }

    pub(super) fn receive(
        &self,
        _output: &output::Output,
        remaining: Duration,
        timeout: &'static str,
    ) -> Incoming {
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        let remaining = {
            let mut direct = self.direct.borrow_mut();
            if _output.uses_queue()
                && let Some(reader) = direct.take()
            {
                // A queued writer can fail while the host is silent. Keep its
                // existing wakeup channel and move the entire buffer exactly once.
                let began = std::time::Instant::now();
                reader.spawn();
                remaining.saturating_sub(began.elapsed())
            } else if let Some(reader) = direct.as_mut() {
                return reader.receive(remaining, timeout);
            } else {
                remaining
            }
        };
        self.queued.recv_timeout(remaining).map_err(|_| timeout)?
    }

    pub(super) fn is_quiet(&self) -> bool {
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        if let Some(reader) = self.direct.borrow().as_ref() {
            return reader.is_quiet();
        }
        true
    }
}

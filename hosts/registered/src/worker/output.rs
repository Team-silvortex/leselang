//! One stdout owner at a time. After a short send only the bounded writer writes.
use std::{
    cell::{Cell, OnceCell},
    io::Write,
    sync::{
        Weak,
        mpsc::{Receiver, SyncSender},
    },
    time::{Duration, Instant},
};

#[cfg(any(target_os = "linux", target_os = "macos"))]
pub(super) mod socket;
#[cfg(test)]
mod tests;
#[cfg(not(test))]
use std::sync::mpsc::sync_channel;
#[cfg(test)]
use tests::sync_channel;

type Receipt = SyncSender<Result<(), String>>;
const WRITE_FAILED: &str = "worker stdout write failed";

struct Frame {
    bytes: Vec<u8>,
    sent: usize,
    separate: Option<Receipt>,
}

struct Queue {
    frames: SyncSender<Frame>,
    flushed: Receiver<Result<(), String>>,
}

pub(super) struct Output {
    queue: OnceCell<Queue>,
    wake: Weak<SyncSender<super::Incoming>>,
    timed_out: Cell<bool>,
    #[cfg(feature = "bench-exchange")]
    clock: Option<std::sync::Arc<super::exchange_bench::Clock>>,
}

pub(super) struct Writer {
    frames: Receiver<Frame>,
    receipt: Receipt,
    wake: Weak<SyncSender<super::Incoming>>,
}

pub(super) fn stdout(
    wake: Weak<SyncSender<super::Incoming>>,
    #[cfg(feature = "bench-exchange")] clock: Option<std::sync::Arc<super::exchange_bench::Clock>>,
) -> Output {
    let output = Output {
        queue: OnceCell::new(),
        wake,
        timed_out: Cell::new(false),
        #[cfg(feature = "bench-exchange")]
        clock,
    };
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    if socket::is_local_stream(&std::io::stdout()) {
        return output;
    }
    output.writer();
    output
}

fn make_queue(wake: Weak<SyncSender<super::Incoming>>) -> (Queue, Writer) {
    let (frames, incoming) = sync_channel(1);
    let (receipt, flushed) = sync_channel(1);
    (
        Queue { frames, flushed },
        Writer {
            frames: incoming,
            receipt,
            wake,
        },
    )
}

impl Output {
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    pub(super) fn uses_queue(&self) -> bool {
        self.queue.get().is_some()
    }

    fn writer(&self) -> &Queue {
        self.queue.get_or_init(|| {
            let (queue, writer) = make_queue(self.wake.clone());
            #[cfg(feature = "bench-exchange")]
            let clock = self.clock.clone();
            std::thread::spawn(move || {
                writer.run(
                    std::io::stdout().lock(),
                    #[cfg(feature = "bench-exchange")]
                    clock.as_deref(),
                );
            });
            queue
        })
    }

    pub(super) fn request<T>(
        &self,
        bytes: Vec<u8>,
        began: Instant,
        timeout: Duration,
        receive: impl FnOnce(Duration) -> Result<T, String>,
    ) -> Result<T, String> {
        if self.timed_out.get() {
            return Err("worker writer unavailable".into());
        }
        let remaining = || timeout.saturating_sub(began.elapsed());
        if remaining().is_zero() {
            return Err("worker request deadline exceeded".into());
        }
        self.enqueue(bytes, None)?;
        // A normal host reply follows the write, so wait for it first. The
        // flush receipt is usually queued by then. An early reply must still
        // pass the flush check within the same request budget.
        let reply = receive(remaining());
        if let Some(queue) = self.queue.get() {
            self.wait(&queue.flushed, remaining())?;
        }
        if reply.is_ok() && remaining().is_zero() {
            return Err("worker request deadline exceeded".into());
        }
        reply
    }

    fn enqueue(&self, bytes: Vec<u8>, separate: Option<Receipt>) -> Result<(), String> {
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        let sent = if self.queue.get().is_none() {
            #[cfg(feature = "bench-exchange")]
            if let Some(clock) = &self.clock {
                clock.writing();
            }
            match socket::send(&std::io::stdout(), &bytes) {
                Ok(n) if n == bytes.len() => return Ok(()),
                Ok(n) => n,
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => 0,
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => 0,
                Err(_) => return Err(WRITE_FAILED.to_owned()),
            }
        } else {
            0
        };
        #[cfg(not(any(target_os = "linux", target_os = "macos")))]
        let sent = 0;
        self.writer()
            .frames
            .try_send(Frame {
                bytes,
                sent,
                separate,
            })
            .map_err(|_| "worker writer unavailable".into())
    }

    fn timeout(&self) -> String {
        self.timed_out.set(true);
        "worker write deadline exceeded".into()
    }

    fn wait(&self, done: &Receiver<Result<(), String>>, timeout: Duration) -> Result<(), String> {
        done.recv_timeout(timeout).map_err(|_| self.timeout())?
    }

    pub(super) fn write(&self, bytes: Vec<u8>, timeout: Duration) -> Result<(), String> {
        let began = Instant::now();
        let remaining = || timeout.saturating_sub(began.elapsed());
        if self.queue.get().is_none() && timeout.is_zero() {
            return Err(self.timeout());
        }
        // Only one write is outstanding. After a timeout the retiring worker
        // can still send a best-effort error frame. Give it a private receipt
        // so a late flush from the original request can never acknowledge it.
        if self.timed_out.get() && self.queue.get().is_some() {
            let (receipt, flushed) = sync_channel(1);
            self.enqueue(bytes, Some(receipt))?;
            return self.wait(&flushed, remaining());
        }
        self.enqueue(bytes, None)?;
        match self.queue.get() {
            Some(queue) => self.wait(&queue.flushed, remaining()),
            None if remaining().is_zero() => Err(self.timeout()),
            None => Ok(()),
        }
    }
}

impl Writer {
    pub(super) fn run(
        self,
        mut writer: impl Write,
        #[cfg(feature = "bench-exchange")] clock: Option<&super::exchange_bench::Clock>,
    ) {
        while let Ok(frame) = self.frames.recv() {
            #[cfg(feature = "bench-exchange")]
            if let Some(clock) = clock {
                clock.writing();
            }
            let result = writer
                .write_all(&frame.bytes[frame.sent..])
                .and_then(|()| writer.flush())
                .map_err(|_| WRITE_FAILED.to_owned());
            let failed = result.is_err();
            let _ = frame
                .separate
                .as_ref()
                .unwrap_or(&self.receipt)
                .try_send(result);
            if failed {
                // The VM may be waiting for a host reply that cannot arrive.
                // A full queue already wakes it. Never keep the reader alive.
                if let Some(replies) = self.wake.upgrade() {
                    let _ = replies.try_send(Err(WRITE_FAILED.to_owned()));
                }
                break;
            }
        }
    }
}

//! Bounded handoff to the sole owner of stdout.
use std::{
    cell::Cell,
    io::Write,
    sync::{
        Weak,
        mpsc::{Receiver, SyncSender},
    },
    time::{Duration, Instant},
};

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
    separate: Option<Receipt>,
}

pub(super) struct Output {
    frames: SyncSender<Frame>,
    flushed: Receiver<Result<(), String>>,
    timed_out: Cell<bool>,
}

pub(super) struct Writer {
    frames: Receiver<Frame>,
    receipt: Receipt,
    wake: Weak<SyncSender<super::Incoming>>,
}

pub(super) fn channel(wake: Weak<SyncSender<super::Incoming>>) -> (Output, Writer) {
    let (frames, incoming) = sync_channel(1);
    let (receipt, flushed) = sync_channel(1);
    (
        Output {
            frames,
            flushed,
            timed_out: Cell::new(false),
        },
        Writer {
            frames: incoming,
            receipt,
            wake,
        },
    )
}

impl Output {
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
        self.wait(&self.flushed, remaining())?;
        if reply.is_ok() && remaining().is_zero() {
            return Err("worker request deadline exceeded".into());
        }
        reply
    }

    fn enqueue(&self, bytes: Vec<u8>, separate: Option<Receipt>) -> Result<(), String> {
        self.frames
            .try_send(Frame { bytes, separate })
            .map_err(|_| "worker writer unavailable".into())
    }

    fn wait(&self, done: &Receiver<Result<(), String>>, timeout: Duration) -> Result<(), String> {
        done.recv_timeout(timeout).map_err(|_| {
            self.timed_out.set(true);
            "worker write deadline exceeded"
        })?
    }

    pub(super) fn write(&self, bytes: Vec<u8>, timeout: Duration) -> Result<(), String> {
        // Only one write is outstanding. After a timeout the retiring worker
        // can still send a best-effort error frame. Give it a private receipt
        // so a late flush from the original request can never acknowledge it.
        if self.timed_out.get() {
            let (receipt, flushed) = sync_channel(1);
            self.enqueue(bytes, Some(receipt))?;
            return self.wait(&flushed, timeout);
        }
        self.enqueue(bytes, None)?;
        self.wait(&self.flushed, timeout)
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
                .write_all(&frame.bytes)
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

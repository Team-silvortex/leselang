use super::*;
use std::{cell::Cell, io, sync::Arc, thread};

thread_local! {
    static CHANNELS: Cell<usize> = const { Cell::new(0) };
}

pub(super) fn sync_channel<T>(bound: usize) -> (SyncSender<T>, Receiver<T>) {
    CHANNELS.set(CHANNELS.get() + 1);
    std::sync::mpsc::sync_channel(bound)
}

const LIMIT: Duration = Duration::from_secs(5);

fn start(writer: Writer, sink: impl Write + Send + 'static) -> thread::JoinHandle<()> {
    thread::spawn(move || {
        writer.run(
            sink,
            #[cfg(feature = "bench-exchange")]
            None,
        )
    })
}

#[test]
fn sequential_frames_allocate_no_new_channels() {
    let (out, writer) = channel(Weak::new());
    let handle = start(writer, io::sink());
    let before = CHANNELS.get();
    for i in 0..64 {
        if i % 2 == 0 {
            out.request(vec![i], Instant::now(), LIMIT, |_| Ok(()))
                .unwrap();
        } else {
            out.write(vec![i], LIMIT).unwrap();
        }
    }
    drop(out);
    handle.join().unwrap();
    assert_eq!(CHANNELS.get() - before, 0);
}

struct Sink {
    bytes: Vec<u8>,
    flushes: SyncSender<Vec<u8>>,
}

fn record(writer: Writer) -> (thread::JoinHandle<()>, Receiver<Vec<u8>>) {
    let (flushes, seen) = sync_channel(4);
    let sink = Sink {
        bytes: vec![],
        flushes,
    };
    (start(writer, sink), seen)
}

impl Write for Sink {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.bytes.extend(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        self.flushes.send(self.bytes.clone()).unwrap();
        if self.bytes.ends_with(b"error\n") {
            return Err(io::ErrorKind::BrokenPipe.into());
        }
        Ok(())
    }
}

#[test]
fn late_request_flush_cannot_confirm_the_error_frame() {
    let (out, writer) = channel(Weak::new());
    // The request is queued, but the writer cannot run before the deadline.
    assert_eq!(
        out.write(b"request\n".to_vec(), Duration::ZERO)
            .unwrap_err(),
        "worker write deadline exceeded"
    );
    let (handle, seen) = record(writer);
    assert_eq!(seen.recv_timeout(LIMIT).unwrap(), b"request\n");
    assert_eq!(
        out.write(b"error\n".to_vec(), LIMIT).unwrap_err(),
        "worker stdout write failed"
    );
    drop(out);
    handle.join().unwrap();
    assert_eq!(seen.into_iter().collect::<Vec<_>>(), [b"request\nerror\n"]);
}

#[test]
fn every_success_requires_its_own_flush() {
    let (out, writer) = channel(Weak::new());
    let (handle, seen) = record(writer);
    out.write(b"one\n".to_vec(), LIMIT).unwrap();
    out.write(b"two\n".to_vec(), LIMIT).unwrap();
    assert_eq!(
        out.write(b"error\n".to_vec(), LIMIT).unwrap_err(),
        "worker stdout write failed"
    );
    handle.join().unwrap();
    assert_eq!(
        out.write(vec![], LIMIT).unwrap_err(),
        "worker writer unavailable"
    );
    assert_eq!(
        seen.into_iter().collect::<Vec<_>>(),
        [
            b"one\n".to_vec(),
            b"one\ntwo\n".to_vec(),
            b"one\ntwo\nerror\n".to_vec()
        ]
    );
}

#[test]
fn wait_for_reply_without_waking_for_flush_but_never_accept_it_on_flush_failure() {
    let (out, writer) = channel(Weak::new());
    let mut pending = None;
    // Start the writer only when the VM enters the receive path. The host's
    // reply is already available, but the subsequent flush will fail.
    let result = out.request(b"error\n".to_vec(), Instant::now(), LIMIT, |_| {
        pending = Some(record(writer));
        Ok("early reply")
    });
    assert_eq!(result.unwrap_err(), "worker stdout write failed");
    let (handle, seen) = pending.unwrap();
    handle.join().unwrap();
    assert_eq!(seen.into_iter().collect::<Vec<_>>(), [b"error\n"]);
}

#[test]
fn a_failed_flush_wakes_a_waiting_vm_even_without_a_host_reply() {
    let (reader, incoming) = sync_channel(1);
    let reader = Arc::new(reader);
    let (out, writer) = channel(Arc::downgrade(&reader));
    let (handle, seen) = record(writer);
    let mut wake = None;
    let result = out.request(b"error\n".to_vec(), Instant::now(), LIMIT, |_| {
        handle.join().unwrap();
        wake = incoming.try_recv().ok();
        Ok(())
    });
    assert_eq!(result.unwrap_err(), "worker stdout write failed");
    assert_eq!(seen.into_iter().collect::<Vec<_>>(), [b"error\n"]);
    assert_eq!(wake, Some(Err("worker stdout write failed".into())));
}

#[test]
fn expired_request_cannot_consume_queued_success_or_start_a_write() {
    let (out, writer) = channel(Weak::new());
    let (handle, seen) = record(writer);
    let began = Instant::now();
    let result = out.request(b"request\n".to_vec(), began, Duration::ZERO, |_| {
        Ok("queued")
    });
    drop(out);
    handle.join().unwrap();
    assert_eq!(result.unwrap_err(), "worker request deadline exceeded");
    assert_eq!(seen.into_iter().count(), 0);
}

#[test]
fn a_write_timeout_only_permits_best_effort_terminal_output() {
    let (out, writer) = channel(Weak::new());
    let first = out.write(b"request\n".to_vec(), Duration::ZERO);
    assert_eq!(first.unwrap_err(), "worker write deadline exceeded");
    let (handle, seen) = record(writer);
    assert_eq!(seen.recv_timeout(LIMIT).unwrap(), b"request\n");
    let next = out.request(b"second\n".to_vec(), Instant::now(), LIMIT, |_| Ok("stale"));
    drop(out);
    handle.join().unwrap();
    assert_eq!(next.unwrap_err(), "worker writer unavailable");
    assert_eq!(seen.into_iter().count(), 0);
}

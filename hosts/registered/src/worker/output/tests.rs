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

fn channel(wake: Weak<SyncSender<super::super::Incoming>>) -> (Output, Writer) {
    let (queue, writer) = make_queue(wake);
    (
        Output {
            queue: OnceCell::from(queue),
            wake: Weak::new(),
            timed_out: Cell::new(false),
            #[cfg(feature = "bench-exchange")]
            clock: None,
        },
        writer,
    )
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
#[test]
fn local_stream_frames_do_not_start_a_writer_queue() {
    use std::{
        io::{BufRead, BufReader, Read},
        os::fd::OwnedFd,
        os::unix::net::UnixStream,
        process::{Command, Stdio},
        sync::{
            Mutex,
            atomic::{AtomicBool, Ordering},
        },
    };

    const CHILD: &str = "LESE_TEST_LOCAL_STDOUT_CHILD";
    const FRAMES: &[u8] = b"ready\nrequest\nreport\n";
    // Larger than the local stream's send buffer. The reader waits for the
    // receive callback before draining, so a short send must queue its suffix.
    let mut large = (0..2 * 1024 * 1024)
        .map(|i| b'a' + (i % 23) as u8)
        .collect::<Vec<_>>();
    large.push(b'\n');
    if std::env::var_os(CHILD).is_some() {
        let before = CHANNELS.get();
        let restart = Arc::new(AtomicBool::new(false));
        let (input, out) = super::super::input::open(
            Some(restart.clone()),
            Arc::new(AtomicBool::new(true)),
            Arc::new(Mutex::new(None)),
            #[cfg(feature = "bench-exchange")]
            None,
        );
        assert!(input.reads_directly());
        // Exercise read-ahead at the framing layer, without admitting tasks.
        assert_eq!(
            input.receive(&out, LIMIT, "missing first record").unwrap(),
            Some(1.into())
        );
        restart.store(true, Ordering::Release);
        out.write(b"ready\n".to_vec(), LIMIT).unwrap();
        out.request(b"request\n".to_vec(), Instant::now(), LIMIT, |_| Ok(()))
            .unwrap();
        out.write(b"report\n".to_vec(), LIMIT).unwrap();
        assert_eq!(
            CHANNELS.get(),
            before,
            "local output created writer channels"
        );
        let expired = stdout(
            Weak::new(),
            #[cfg(feature = "bench-exchange")]
            None,
        );
        assert_eq!(
            expired
                .write(b"expired\n".to_vec(), Duration::ZERO)
                .unwrap_err(),
            "worker write deadline exceeded"
        );
        assert!(
            expired
                .request(b"stale\n".to_vec(), Instant::now(), LIMIT, |_| Ok(()))
                .is_err()
        );
        out.request(large, Instant::now(), LIMIT, |remaining| {
            eprintln!("drain");
            assert!(
                remaining > LIMIT - Duration::from_secs(1),
                "send waited for socket timeout"
            );
            assert_eq!(
                input.receive(&out, remaining, "lost buffered record")?,
                Some(2.into())
            );
            assert!(!input.reads_directly());
            Ok(())
        })
        .unwrap();
        out.write(b"tail\n".to_vec(), LIMIT).unwrap();
        assert_eq!(
            CHANNELS.get(),
            before + 2,
            "one permanent writer after pressure"
        );
        return;
    }

    let (mut peer, sink) = UnixStream::pair().unwrap();
    let (mut source, stdin) = UnixStream::pair().unwrap();
    source.write_all(b"1\n2\n").unwrap();
    sink.set_write_timeout(Some(Duration::from_secs(2)))
        .unwrap();
    peer.set_read_timeout(Some(LIMIT)).unwrap();
    let mut child = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "worker::output::tests::local_stream_frames_do_not_start_a_writer_queue",
            "--nocapture",
        ])
        .env(CHILD, "1")
        .stdin(OwnedFd::from(stdin))
        .stdout(OwnedFd::from(sink))
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stderr = BufReader::new(child.stderr.take().unwrap());
    let mut message = String::new();
    stderr.read_line(&mut message).unwrap();
    let mut bytes = Vec::new();
    peer.read_to_end(&mut bytes).unwrap();
    let result = child.wait().unwrap();
    stderr.read_to_string(&mut message).unwrap();
    assert!(result.success(), "{message}");
    assert_eq!(message, "drain\n");
    let start = bytes
        .windows(FRAMES.len())
        .position(|s| s == FRAMES)
        .unwrap()
        + FRAMES.len();
    assert!(
        bytes[start..].starts_with(&large),
        "partial frame was duplicated or truncated"
    );
    assert!(bytes[start + large.len()..].starts_with(b"tail\n"));
}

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

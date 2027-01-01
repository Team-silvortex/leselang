//! Match the connected local streams used by the Node host, alongside the pipe tests.
use super::*;
use std::{os::fd::OwnedFd, os::unix::net::UnixStream, time::Duration};

fn open(contract: &str) -> Worker {
    let contract: Value = serde_json::from_str(contract).unwrap();
    let (input, source) = UnixStream::pair().unwrap();
    let (output, sink) = UnixStream::pair().unwrap();
    let limit = Some(Duration::from_secs(12));
    input.set_write_timeout(limit).unwrap();
    output.set_read_timeout(limit).unwrap();
    let mut child = Command::new(WORKER)
        .arg(contract["flag"].as_str().unwrap())
        .stdin(OwnedFd::from(source))
        .stdout(OwnedFd::from(sink))
        .spawn()
        .unwrap();
    child.stdin = Some(OwnedFd::from(input).into());
    child.stdout = Some(OwnedFd::from(output).into());
    Worker::ready(contract, child)
}

#[test]
fn inventory_refreshes_grants_and_never_accepts_a_previous_reply() {
    for (contract, compilation) in [(CONTRACT, Value::Null), (COMPILED, json!("compiled"))] {
        inventory_sequence(open(contract));
        stale_reply(open(contract), &compilation);
    }
}

#[test]
fn full_size_frames_span_reads_and_idle_eof_is_clean() {
    let mut worker = open(CONTRACT);
    pure(&mut worker, 1);
    let start = worker.start(2, &worker.contract["sequence"][0]);
    worker.padded(&start, 128 * 1024);
    let req = worker.read();
    assert_eq!(req["kind"], "request");
    worker.padded(&reply(&req, json!("42")), 64 * 1024);
    let report = worker.reported(&start["scope"]);
    assert_eq!(report["effects"], 1);
    drop(worker.child.stdin.take());
    worker.closed(true);
}

#[test]
fn truncated_or_oversized_replies_retire_the_worker() {
    for truncated in [true, false] {
        let mut worker = open(COMPILED);
        worker.send(&worker.start(1, &worker.contract["sequence"][0]));
        let frame = reply(&worker.read(), json!("42"));
        if truncated {
            write!(worker.child.stdin.take().unwrap(), "{frame}").unwrap();
        } else {
            worker.padded(&frame, 64 * 1024 + 1);
        }
        assert_eq!(worker.read()["kind"], "error");
        worker.closed(false);
    }
}

#[test]
fn extra_bytes_with_the_reservation_reply_prevent_the_next_effect() {
    let mut worker = open(CONTRACT);
    worker.send(&worker.start(1, &worker.contract["sequence"][1]));
    let request = worker.read();
    assert_eq!(request["request"]["operation"], "stock.reserve");
    let receipt = reply(&request, json!("9007199254740993"));
    // The next turn belongs to the worker. An incomplete second frame is
    // already unexpected input, even if the first receipt matches exactly.
    let bytes = format!("{receipt}\n{{");
    worker
        .child
        .stdin
        .as_mut()
        .unwrap()
        .write_all(bytes.as_bytes())
        .unwrap();
    assert_eq!(worker.read()["kind"], "error");
    worker.closed(false);
}

#[test]
fn partial_reply_without_eof_hits_the_request_deadline() {
    let mut worker = open(CONTRACT);
    let started = std::time::Instant::now();
    worker.send(&worker.start(1, &worker.contract["sequence"][0]));
    let request = worker.read();
    assert_eq!(request["kind"], "request");
    // The peer stays open. Waiting for the rest of the line must still be bounded.
    worker
        .child
        .stdin
        .as_mut()
        .unwrap()
        .write_all(b"{")
        .unwrap();
    let frame = worker.read();
    assert!(started.elapsed() >= Duration::from_secs(5));
    assert_eq!(frame["kind"], "error");
    assert_eq!(
        frame["error"],
        "worker reply deadline exceeded; outcome may be partial"
    );
    worker.closed(false);
}

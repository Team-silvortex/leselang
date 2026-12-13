use serde_json::{Value, json};
use std::{
    collections::BTreeSet,
    io::{BufRead, BufReader, Write},
    process::{Child, ChildStdout, Command, Stdio},
};

const WORKER: &str = env!("CARGO_BIN_EXE_leselang-agent-worker");
const CONTRACT: &str =
    include_str!("../../../fixtures/application-operations/worker-reuse-v1.json");
const OUTCOMES: &str =
    include_str!("../../../fixtures/application-operations/direct-task-outcomes.json");
const INTERFACES: &str = include_str!("../../../fixtures/application-operations/interface-v1.json");

struct Worker {
    child: Child,
    output: BufReader<ChildStdout>,
    contract: Value,
    challenges: BTreeSet<String>,
    next: Value,
}

impl Worker {
    fn open() -> Self {
        let contract: Value = serde_json::from_str(CONTRACT).unwrap();
        let mut child = Command::new(WORKER)
            .arg(contract["flag"].as_str().unwrap())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let output = BufReader::new(child.stdout.take().unwrap());
        let mut worker = Worker {
            child,
            output,
            contract,
            challenges: BTreeSet::new(),
            next: Value::Null,
        };
        let ready = worker.read();
        assert_eq!(
            ready,
            json!({"agent_worker_version":worker.contract["agent_worker_version"],
            "kind":"operations_ready","reuse_version":worker.contract["reuse_version"],
            "challenge":ready["challenge"]})
        );
        worker.challenge(&ready["challenge"]);
        worker.next = ready["challenge"].clone();
        worker
    }

    fn challenge(&mut self, value: &Value) {
        let text = value.as_str().unwrap();
        assert_eq!(text.len(), 64);
        assert!(
            text.bytes()
                .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
        );
        assert!(self.challenges.insert(text.into()));
    }

    fn send(&mut self, frame: &Value) {
        writeln!(self.child.stdin.as_mut().unwrap(), "{frame}").unwrap();
    }

    fn padded(&mut self, frame: &Value, bytes: usize) {
        let mut line = serde_json::to_vec(frame).unwrap();
        line.resize(bytes - 1, b' ');
        line.push(b'\n');
        self.child.stdin.as_mut().unwrap().write_all(&line).unwrap();
    }

    fn read(&mut self) -> Value {
        let mut line = String::new();
        assert!(
            self.output.read_line(&mut line).unwrap() > 0,
            "missing sequential worker frame"
        );
        serde_json::from_str(&line).unwrap()
    }

    fn start(&self, session: usize, step: &Value) -> Value {
        let interfaces: Value = serde_json::from_str(INTERFACES).unwrap();
        let mut operations = interfaces["valid"][0]["descriptor"]["operations"].clone();
        for op in operations.as_array_mut().unwrap() {
            op.as_object_mut().unwrap().remove("effect");
        }
        let source = match step["task"].as_str().unwrap() {
            "read_stock" => "fn main() = stock.available()",
            "reserve_stock" => {
                "fn main(item: string) = bind(_lese_0: stock.reserve(item: item), body: stock.remaining(ticket: _lese_0))"
            }
            _ => panic!("unexpected inventory task"),
        };
        json!({"agent_worker_version":self.contract["agent_worker_version"], "kind":"start",
            "profile":self.contract["profile"], "scope":{"window":"test","epoch":"one","session":session.to_string()},
            "source":source,"operations":operations,"arguments":step["arguments"],"grants":step["grants"],
            "start_challenge":self.next})
    }

    fn reported(&mut self, scope: &Value) -> Value {
        let frame = self.read();
        assert_eq!(
            frame,
            json!({"agent_worker_version":4, "kind":"report", "scope":scope,
            "report_json":frame["report_json"],"next_challenge":frame["next_challenge"]})
        );
        self.challenge(&frame["next_challenge"]);
        self.next = frame["next_challenge"].clone();
        serde_json::from_str(frame["report_json"].as_str().unwrap()).unwrap()
    }

    fn closed(mut self, success: bool) {
        assert!(self.output.fill_buf().unwrap().is_empty());
        assert_eq!(self.child.wait().unwrap().success(), success);
    }
}

fn reply(frame: &Value, value: Value) -> Value {
    let req = &frame["request"];
    json!({"agent_worker_version":4,"kind":"reply","challenge":frame["challenge"],
        "reply":{"transport_version":1,"window":req["window"],"epoch":req["epoch"],"session":req["session"],
            "request_id":req["request_id"],"status":"ok","value":value,"error":null}})
}

#[test]
fn one_process_refreshes_grants_fuel_and_request_ids_without_resetting_the_application() {
    let mut worker = Worker::open();
    let stock: Value = serde_json::from_str(OUTCOMES).unwrap();
    let mut ledger = stock["ledgers"]["initial"].clone();
    let sequence = worker.contract["sequence"].clone();
    for (index, step) in sequence.as_array().unwrap().iter().enumerate() {
        let start = worker.start(index, step);
        worker.send(&start);
        let expected = &stock["outcomes"][step["outcome"].as_str().unwrap()];
        if expected["status"] == "failed" {
            assert_eq!(worker.read()["kind"], "error");
        } else {
            for id in 1..=expected["effects"].as_u64().unwrap() {
                let frame = worker.read();
                assert_eq!(frame["kind"], "request");
                let req = &frame["request"];
                assert_eq!(req["session"], start["scope"]["session"]);
                assert_eq!(req["request_id"], id);
                worker.challenge(&frame["challenge"]);
                let result = match req["operation"].as_str().unwrap() {
                    "stock.available" => ledger["available"].clone(),
                    "stock.reserve" => {
                        let ticket = "9007199254740993";
                        ledger["reservations"]
                            .as_array_mut()
                            .unwrap()
                            .push(json!([ticket, req["arguments"]["item"]]));
                        let available = ledger["available"]
                            .as_str()
                            .unwrap()
                            .parse::<u64>()
                            .unwrap();
                        ledger["available"] = json!((available - 1).to_string());
                        json!(ticket)
                    }
                    "stock.remaining" => {
                        assert_eq!(req["arguments"]["ticket"], ledger["reservations"][0][0]);
                        ledger["available"].clone()
                    }
                    _ => panic!("unexpected operation {req}"),
                };
                worker.send(&reply(&frame, result));
            }
            let report = worker.reported(&start["scope"]);
            for key in ["effects", "result", "fuel_remaining"] {
                assert_eq!(report[key], expected[key], "{index} {key}");
            }
        }
        assert_eq!(ledger, stock["ledgers"][step["ledger"].as_str().unwrap()]);
    }
    worker.closed(false);
}

#[test]
fn stale_start_challenges_do_not_authorize_another_task() {
    let mut worker = Worker::open();
    let first = worker.next.clone();
    pure(&mut worker, 1);
    let mut stale = worker.start(2, &worker.contract["sequence"][1]);
    stale["start_challenge"] = first;
    worker.send(&stale);
    assert_eq!(worker.read()["kind"], "error");
    worker.closed(false);
}

fn pure(worker: &mut Worker, id: usize) {
    let mut start = worker.start(id, &worker.contract["sequence"][0]);
    start["source"] = json!("fn main() = true");
    worker.send(&start);
    assert_eq!(worker.reported(&start["scope"])["result"]["value"], true);
}

#[test]
fn reuse_pins_the_endpoint_and_forbids_session_replay() {
    for key in ["session", "epoch", "window"] {
        let mut worker = Worker::open();
        pure(&mut worker, 1);
        pure(&mut worker, 2);
        let mut invalid = worker.start(3, &worker.contract["sequence"][1]);
        invalid["scope"][key] = json!("1");
        worker.send(&invalid);
        assert_eq!(worker.read()["kind"], "error", "{key}");
        worker.closed(false);
    }
}

#[test]
fn reuse_requires_explicit_lese_operations_profile() {
    for legacy in [false, true] {
        let mut worker = Worker::open();
        let mut invalid = worker.start(1, &worker.contract["sequence"][0]);
        if legacy {
            invalid["profile"] = json!("javascript.operations");
        } else {
            invalid.as_object_mut().unwrap().remove("profile");
        }
        worker.send(&invalid);
        assert_eq!(worker.read()["kind"], "error");
        worker.closed(false);
    }
}

#[test]
fn reuse_stops_at_the_contract_limit() {
    let mut worker = Worker::open();
    let limit = worker.contract["max_starts"].as_u64().unwrap();
    for id in 1..=limit {
        pure(&mut worker, id as usize);
    }
    worker.closed(true);
}

#[test]
fn reuse_accepts_idle_eof_only_between_complete_tasks() {
    let mut worker = Worker::open();
    pure(&mut worker, 1);
    drop(worker.child.stdin.take());
    worker.closed(true);

    let mut truncated = Worker::open();
    pure(&mut truncated, 1);
    truncated
        .child
        .stdin
        .take()
        .unwrap()
        .write_all(b"{")
        .unwrap();
    assert_eq!(truncated.read()["kind"], "error");
    truncated.closed(false);
}

#[test]
fn a_previous_reply_cannot_complete_the_new_session_with_request_id_one() {
    let mut worker = Worker::open();
    let first = worker.start(1, &worker.contract["sequence"][0]);
    worker.send(&first);
    let old = reply(&worker.read(), json!("42"));
    worker.send(&old);
    worker.reported(&first["scope"]);
    worker.send(&worker.start(2, &worker.contract["sequence"][0]));
    let current = worker.read();
    assert_eq!(current["request"]["request_id"], old["reply"]["request_id"]);
    assert_ne!(current["challenge"], old["challenge"]);
    worker.send(&old);
    assert_eq!(worker.read()["kind"], "error");
    worker.closed(false);
}

#[test]
fn a_reused_start_retains_the_larger_limit_without_extending_the_reply_budget() {
    let mut worker = Worker::open();
    pure(&mut worker, 1);
    worker.padded(
        &worker.start(2, &worker.contract["sequence"][0]),
        128 * 1024,
    );
    let req = worker.read();
    assert_eq!(req["kind"], "request");
    worker.padded(&reply(&req, json!("42")), 64 * 1024 + 1);
    assert_eq!(worker.read()["kind"], "error");
    worker.closed(false);
}

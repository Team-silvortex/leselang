use serde_json::{Value, json};
use std::{
    collections::BTreeSet,
    io::{BufRead, BufReader, Write},
    process::{Child, ChildStdout, Command, Stdio},
};

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[path = "worker_reuse/local.rs"]
mod local;

const WORKER: &str = env!("CARGO_BIN_EXE_leselang-agent-worker");
const CONTRACT: &str =
    include_str!("../../../fixtures/application-operations/worker-reuse-v1.json");
const COMPILED: &str =
    include_str!("../../../fixtures/application-operations/worker-reuse-v2.json");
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
        Self::with_contract(CONTRACT)
    }

    fn with_contract(contract: &str) -> Self {
        Self::launch(contract, &mut Command::new(WORKER))
    }

    fn launch(contract: &str, command: &mut Command) -> Self {
        let contract: Value = serde_json::from_str(contract).unwrap();
        let child = command
            .arg(contract["flag"].as_str().unwrap())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        Self::ready(contract, child)
    }

    fn ready(contract: Value, mut child: Child) -> Self {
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
        let frame: Value = serde_json::from_str(&line).unwrap();
        if frame["kind"] == "report" || frame["kind"] == "operations_ready" {
            // Preserve the compact, sorted Value envelopes byte for byte.
            assert_eq!(line, format!("{frame}\n"));
        }
        frame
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
        self.completion(scope, &Value::Null)
    }

    fn completion(&mut self, scope: &Value, compilation: &Value) -> Value {
        let frame = self.read();
        let mut expected = json!({"agent_worker_version":4, "kind":"report", "scope":scope,
            "report_json":frame["report_json"],"next_challenge":frame["next_challenge"]});
        if !compilation.is_null() {
            expected["compilation"] = compilation.clone();
        }
        assert_eq!(frame, expected);
        self.challenge(&frame["next_challenge"]);
        self.next = frame["next_challenge"].clone();
        serde_json::from_str(frame["report_json"].as_str().unwrap()).unwrap()
    }

    fn closed(mut self, success: bool) {
        assert!(self.output.fill_buf().unwrap().is_empty());
        assert_eq!(self.child.wait().unwrap().success(), success);
    }
}

#[test]
fn exchange_benchmark_requires_explicit_selection() {
    let mut worker = Worker::launch(COMPILED, Command::new(WORKER).stderr(Stdio::piped()));
    let call = worker.start(1, &worker.contract["sequence"][0]);
    worker.send(&call);
    let request = worker.read();
    worker.send(&reply(&request, json!("42")));
    worker.completion(&call["scope"], &json!("compiled"));
    drop(worker.child.stdin.take());
    let output = worker.child.wait_with_output().unwrap();
    assert!(output.status.success());
    assert!(output.stderr.is_empty());

    let mut modes = vec!["--serve"];
    if !cfg!(feature = "bench-exchange") {
        modes.extend(["--serve-operations=v1", "--serve-operations=v2"]);
    }
    for flag in modes {
        for probe in ["--bench-exchange", "--bench-invocation"] {
            let output = Command::new(WORKER).args([probe, flag]).output().unwrap();
            assert!(!output.status.success());
            assert!(output.stdout.is_empty());
        }
    }
}

#[cfg(feature = "bench-exchange")]
fn measured(contract: &str) -> Worker {
    Worker::launch(
        contract,
        Command::new(WORKER)
            .arg("--bench-exchange")
            .stderr(Stdio::piped()),
    )
}

#[cfg(feature = "bench-exchange")]
#[test]
fn exchange_benchmark_keeps_reports_intact_and_samples_only_ordered_durations() {
    for (contract, reserve_index) in [(CONTRACT, 1), (COMPILED, 2)] {
        let mut worker = measured(contract);
        for step in 1..=3 {
            let mut start = worker.start(step, &worker.contract["sequence"][reserve_index]);
            if step == 1 {
                start["source"] = json!("fn main() = true");
                start["arguments"] = json!({});
            }
            worker.send(&start);
            if step > 1 {
                for value in ["9007199254740993", "9007199254740998"] {
                    let request = worker.read();
                    assert_eq!(request["kind"], "request");
                    worker.send(&reply(&request, json!(value)));
                }
            }
            let status = if contract == CONTRACT {
                Value::Null
            } else if step == 3 {
                json!("reused")
            } else {
                json!("compiled")
            };
            let report = worker.completion(&start["scope"], &status);
            assert_eq!(report["effects"], if step == 1 { 0 } else { 2 });
        }
        drop(worker.child.stdin.take());
        let output = worker.child.wait_with_output().unwrap();
        assert!(output.status.success());
        let stderr = std::str::from_utf8(&output.stderr).unwrap();
        assert_eq!(stderr.lines().count(), 1);
        let samples: Vec<Value> =
            serde_json::from_str(stderr.strip_prefix("LESE_EXCHANGE ").unwrap()).unwrap();
        assert_eq!(samples.len(), 4);
        for (i, sample) in samples.iter().enumerate() {
            assert_eq!(sample["start"], i / 2 + 2);
            assert_eq!(sample["request"], i % 2 + 1);
            assert_eq!(sample.as_object().unwrap().len(), 8);
            let parts: u64 = [
                "encode_ns",
                "decode_ns",
                "outbound_ns",
                "inbound_ns",
                "transit_ns",
            ]
            .iter()
            .map(|key| sample[key].as_u64().unwrap())
            .sum();
            assert!(sample["exchange_ns"].as_u64().unwrap() >= parts);
            assert!(sample["transit_ns"].as_u64().unwrap() > 0);
        }
    }
}

#[cfg(feature = "bench-exchange")]
#[test]
fn exchange_benchmark_emits_at_rotation_and_discards_failed_runs() {
    for fail in [false, true] {
        let mut worker = measured(COMPILED);
        let limit = worker.contract["max_starts"].as_u64().unwrap() as usize;
        for start in 1..=limit {
            let call = worker.start(start, &worker.contract["sequence"][0]);
            worker.send(&call);
            let request = worker.read();
            if fail && start == 2 {
                worker.send(&reply(&request, json!(42)));
                assert_eq!(worker.read()["kind"], "error");
                break;
            }
            worker.send(&reply(&request, json!("42")));
            worker.completion(
                &call["scope"],
                &json!(if start == 1 { "compiled" } else { "reused" }),
            );
        }
        let output = worker.child.wait_with_output().unwrap();
        assert_eq!(output.status.success(), !fail);
        let stderr = std::str::from_utf8(&output.stderr).unwrap();
        if fail {
            assert!(!stderr.contains("LESE_EXCHANGE"));
        } else {
            let rows: Vec<Value> =
                serde_json::from_str(stderr.strip_prefix("LESE_EXCHANGE ").unwrap()).unwrap();
            assert_eq!(rows.len(), limit);
            assert_eq!(rows[limit - 1]["start"], limit);
        }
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
    inventory_sequence(Worker::open());
}

#[test]
fn compiled_inventory_reuses_code_with_new_arguments_fuel_receipts_and_grants() {
    inventory_sequence(Worker::with_contract(COMPILED));
}

#[test]
fn compiled_program_checks_cold_branch_permissions_again_before_any_effect() {
    let mut worker = Worker::with_contract(COMPILED);
    let mut start = worker.start(1, &worker.contract["sequence"][0]);
    start["source"] = json!(
        r#"fn main() = choose(when: true, then: stock.available(), otherwise: stock.reserve(item: "hidden"))"#
    );
    start["grants"] = json!(["stock.read", "stock.write"]);
    worker.send(&start);
    let read = worker.read();
    assert_eq!(read["request"]["operation"], "stock.available");
    worker.send(&reply(&read, json!("17")));
    worker.completion(&start["scope"], &json!("compiled"));

    start["start_challenge"] = worker.next.clone();
    start["scope"]["session"] = json!("revoked");
    start["grants"] = json!(["stock.read"]);
    worker.send(&start);
    // Even the first read would be too early. The unused write must be
    // checked by the compiler before the program can issue any request.
    assert_eq!(worker.read()["kind"], "error");
    worker.closed(false);
}

#[test]
fn compiled_key_includes_source_grants_and_all_declarations_with_one_slot() {
    let mut worker = Worker::with_contract(COMPILED);
    let mut base = worker.start(0, &worker.contract["sequence"][0]);
    base["source"] = json!("fn main() = true");
    let mut previous = base.clone();
    let mut id = 0;
    let mut run = |start: &Value, status: &str| {
        let mut call = start.clone();
        id += 1;
        call["start_challenge"] = worker.next.clone();
        call["scope"]["session"] = json!(id.to_string());
        worker.send(&call);
        let report = worker.completion(&call["scope"], &json!(status));
        assert_eq!(report["effects"], 0);
        assert_eq!(
            report["result"]["value"],
            call["source"] == "fn main() = true"
        );
    };
    run(&base, "compiled");
    run(&base, "reused");
    previous["source"] = json!("fn main() = false");
    run(&previous, "compiled");
    run(&base, "compiled");
    let mut changed = base.clone();
    changed["grants"] = json!(["stock.read", "stock.write"]);
    run(&changed, "compiled");
    changed["operations"].as_array_mut().unwrap().reverse();
    run(&changed, "compiled");
    let op = changed["operations"]
        .as_array()
        .unwrap()
        .iter()
        .position(|op| op["name"] == "stock.reserve")
        .unwrap();
    for (field, value) in [
        ("name", json!("stock.hold")),
        ("result", json!("boolean")),
        ("parameters", json!({"item":"boolean"})),
        ("parameters", json!({"part":"boolean"})),
        ("capability", json!("stock.read")),
    ] {
        if field == "capability" {
            changed["grants"] = json!(["stock.read"]);
            run(&changed, "compiled");
        }
        changed["operations"][op][field] = value;
        run(&changed, "compiled");
        run(&changed, "reused");
    }
    drop(worker.child.stdin.take());
    worker.closed(true);
}

#[test]
fn compiled_hit_still_admits_the_new_arguments_and_rejects_duplicate_grants() {
    for (field, value) in [
        ("arguments", json!({})),
        ("arguments", json!({"other":"abc"})),
        ("arguments", json!({"item":"a".repeat(4097)})),
        ("arguments", json!({"item":"a\0b"})),
        ("grants", json!(["stock.read", "stock.read"])),
    ] {
        let mut worker = Worker::with_contract(COMPILED);
        let mut start = worker.start(1, &worker.contract["sequence"][0]);
        start["source"] = json!("fn main(item: string) = item");
        start["arguments"] = json!({"item":"first"});
        worker.send(&start);
        worker.completion(&start["scope"], &json!("compiled"));
        start["start_challenge"] = worker.next.clone();
        start["scope"]["session"] = json!("invalid");
        start[field] = value;
        worker.send(&start);
        assert_eq!(worker.read()["kind"], "error");
        worker.closed(false);
    }
}

fn inventory_sequence(mut worker: Worker) {
    let mut stock: Value = serde_json::from_str(OUTCOMES).unwrap();
    for key in ["outcomes", "ledgers"] {
        if let Some(extra) = worker.contract[key].as_object() {
            stock[key].as_object_mut().unwrap().extend(extra.clone());
        }
    }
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
                        let ticket = (9_007_199_254_740_993_u64
                            + ledger["reservations"].as_array().unwrap().len() as u64)
                            .to_string();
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
                        assert_eq!(
                            req["arguments"]["ticket"],
                            ledger["reservations"].as_array().unwrap().last().unwrap()[0]
                        );
                        ledger["available"].clone()
                    }
                    _ => panic!("unexpected operation {req}"),
                };
                worker.send(&reply(&frame, result));
            }
            let report = worker.completion(&start["scope"], &step["compilation"]);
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
    stale_reply(Worker::open(), &Value::Null);
}

#[test]
fn compiled_hit_rejects_a_late_reply_with_the_same_request_id() {
    stale_reply(Worker::with_contract(COMPILED), &json!("compiled"));
}

fn stale_reply(mut worker: Worker, compilation: &Value) {
    let first = worker.start(1, &worker.contract["sequence"][0]);
    worker.send(&first);
    let old = reply(&worker.read(), json!("42"));
    worker.send(&old);
    worker.completion(&first["scope"], compilation);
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

#[cfg(feature = "bench-exchange")]
#[test]
fn exchange_benchmark_invocation_covers_both_handoffs_and_omits_failed_runs() {
    for contract in [CONTRACT, COMPILED] {
        for fail in [false, true] {
            let mut worker = Worker::launch(
                contract,
                Command::new(WORKER)
                    .arg("--bench-invocation")
                    .stderr(Stdio::piped()),
            );
            for step in 1..=3 {
                let start = worker.start(step, &worker.contract["sequence"][0]);
                worker.send(&start);
                let request = worker.read();
                if fail && step == 2 {
                    worker.send(&reply(&request, json!(42)));
                    assert_eq!(worker.read()["kind"], "error");
                    break;
                }
                worker.send(&reply(&request, json!("42")));
                let status = if contract == CONTRACT {
                    Value::Null
                } else if step == 1 {
                    json!("compiled")
                } else {
                    json!("reused")
                };
                assert_eq!(worker.completion(&start["scope"], &status)["effects"], 1);
            }
            let output = worker.child.wait_with_output().unwrap();
            assert_eq!(output.status.success(), !fail);
            let stderr = std::str::from_utf8(&output.stderr).unwrap();
            if fail {
                assert!(!stderr.contains("LESE_INVOCATION"));
                continue;
            }
            let sample: Value =
                serde_json::from_str(stderr.strip_prefix("LESE_INVOCATION ").unwrap()).unwrap();
            assert_eq!(sample.as_object().unwrap().len(), 2);
            for key in ["tasks", "effects"] {
                assert_eq!(sample[key].as_array().unwrap().len(), 3);
            }
            for i in 0..3 {
                let task = &sample["tasks"][i];
                let effect = &sample["effects"][i];
                assert_eq!(task.as_object().unwrap().len(), 5);
                assert_eq!(task["start"], i + 1);
                assert_eq!(effect["start"], task["start"]);
                assert_eq!(effect.as_object().unwrap().len(), 8);
                for key in ["start_decode_ns", "start_handoff_ns", "report_handoff_ns"] {
                    assert!(task[key].is_u64());
                }
                assert!(
                    task["local_ns"].as_u64().unwrap() >= effect["exchange_ns"].as_u64().unwrap()
                );
            }
        }
    }
}

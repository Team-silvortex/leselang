use serde_json::{Value, json};
use std::{
    io::{BufRead, BufReader, Write},
    process::{Command, Stdio},
};

const WORKER: &str = env!("CARGO_BIN_EXE_leselang-agent-worker");
const FLAG: &str = "--profile-operations=v1";

fn start() -> Value {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../fixtures/application-operations/two-effects.json"
    ))
    .unwrap();
    json!({"agent_worker_version":4, "kind":"start", "profile":"lese.operations",
        "scope":{"window":"test","epoch":"one","session":"sample"}, "operations":fixture["operations"],
        "source":fixture["source"], "arguments":fixture["arguments"], "grants":fixture["grants"]})
}

fn read(output: &mut impl BufRead) -> Value {
    let mut line = String::new();
    assert!(
        output.read_line(&mut line).unwrap() > 0,
        "worker closed before expected frame"
    );
    serde_json::from_str(&line).unwrap()
}

fn run(flags: &[&str], start: &Value, reject_read: bool) -> (Value, u32) {
    let mut child = Command::new(WORKER)
        .args(flags)
        .arg("--serve")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut input = child.stdin.take().unwrap();
    let mut output = BufReader::new(child.stdout.take().unwrap());
    if flags.contains(&FLAG) {
        assert_eq!(
            read(&mut output),
            json!({"agent_worker_version":4,"kind":"profile_ready","profile_version":1})
        );
    }
    writeln!(input, "{start}").unwrap();
    let mut writes = 0;
    let mut balance = 9_007_199_254_740_992u64;
    let terminal = loop {
        let frame = read(&mut output);
        if frame["kind"] != "request" {
            break frame;
        }
        let req = &frame["request"];
        let rejected = match req["operation"].as_str().unwrap() {
            "meter.add" => {
                balance += req["arguments"]["amount"]
                    .as_str()
                    .unwrap()
                    .parse::<u64>()
                    .unwrap();
                writes += 1;
                false
            }
            "meter.read" | "meter.field" => reject_read,
            other => panic!("unexpected operation {other}"),
        };
        let reply = json!({"agent_worker_version":4,"kind":"reply","challenge":frame["challenge"],
            "reply":{"transport_version":1,"window":req["window"],"epoch":req["epoch"],"session":req["session"],
            "request_id":req["request_id"],"status":if rejected {"rejected"} else {"ok"},
            "value":if rejected { Value::Null } else { json!(balance.to_string()) },
            "error":if rejected {json!("read_denied")} else {Value::Null}
        }});
        writeln!(input, "{reply}").unwrap();
    };
    assert!(output.fill_buf().unwrap().is_empty());
    let closed = child.wait_with_output().unwrap();
    assert_eq!(closed.status.success(), terminal["kind"] == "report");
    if flags.contains(&"--log-session") {
        assert!(
            String::from_utf8(closed.stderr)
                .unwrap()
                .contains("session_started")
        );
    }
    assert_eq!(balance, 9_007_199_254_740_992 + u64::from(writes));
    (terminal, writes)
}

fn remove_profile(frame: &mut Value, accepted: u32, exchanges: u32, compile: bool, vm: bool) {
    let p = frame
        .as_object_mut()
        .unwrap()
        .remove("worker_profile")
        .unwrap();
    assert_eq!(p.as_object().unwrap().len(), 5);
    for (key, present) in [("compile_ns", compile), ("vm_local_ns", vm)] {
        if present {
            assert!(p[key].as_u64().is_some(), "{key}: {p}");
        } else {
            assert_eq!(p.get(key), Some(&Value::Null));
        }
    }
    assert_eq!(p["effects_accepted"], accepted);
    assert_eq!(p["exchange_count"], exchanges);
    let elapsed = p["exchange_ns"].as_u64().unwrap();
    if exchanges == 0 {
        assert_eq!(elapsed, 0);
    }
}

#[test]
fn profiled_two_effects_preserve_success_and_partial_failure() {
    for reject_read in [false, true] {
        let (ordinary, writes) = run(&[], &start(), reject_read);
        assert_eq!(writes, 1);
        if !reject_read {
            let report: Value =
                serde_json::from_str(ordinary["report_json"].as_str().unwrap()).unwrap();
            assert_eq!(report["effects"], 2);
            assert_eq!(
                report["result"],
                json!({"type":"integer","value":"9007199254740993"})
            );
            assert_eq!(report["fuel_remaining"], 9994);
        }
        let (mut timed, actual) = run(&[FLAG, "--log-session", "sample"], &start(), reject_read);
        assert_eq!(actual, writes);
        remove_profile(&mut timed, if reject_read { 1 } else { 2 }, 2, true, true);
        assert_eq!(timed, ordinary);
    }
}

#[test]
fn profiling_preserves_compile_diagnostics_and_leaves_unentered_vm_unknown() {
    let mut invalid = start();
    invalid["source"] = json!("fn main() = missing.operation()");
    invalid["compile_diagnostics"] = json!("v1");
    let (ordinary, writes) = run(&[], &invalid, false);
    assert_eq!(writes, 0);
    assert_eq!(ordinary["diagnostic"]["code"], "unknown_operation");
    let (mut timed, writes) = run(&[FLAG], &invalid, false);
    assert_eq!(writes, 0);
    remove_profile(&mut timed, 0, 0, true, false);
    assert_eq!(timed, ordinary);
}

#[test]
fn scalar_nesting_diagnostics_preserve_v4_admission_and_effects() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../fixtures/application-operations/scalar-nesting-v2.json"
    ))
    .unwrap();
    for case in fixture["cases"].as_array().unwrap() {
        let mut task = start();
        for key in ["profile", "operations", "grants"] {
            task[key] = fixture[key].clone();
        }
        task["source"] = case["source"].clone();
        let effects = u32::try_from(case["effects"].as_u64().unwrap()).unwrap();
        let (ordinary, writes) = run(&[], &task, false);
        assert_eq!(writes, 0);
        assert!(ordinary.get("diagnostic").is_none());
        task["compile_diagnostics"] = json!("v1");
        assert_eq!(run(&[], &task, false), (ordinary.clone(), 0));
        task["compile_diagnostics"] = fixture["compile_diagnostics"].clone();
        let (mut timed, writes) = run(&[FLAG], &task, false);
        assert_eq!(writes, 0);
        if let Some(expected) = case.get("diagnostic") {
            assert_eq!(ordinary["kind"], "error");
            assert_eq!(
                timed.as_object_mut().unwrap().remove("diagnostic").as_ref(),
                Some(expected),
                "{}",
                case["id"]
            );
        } else {
            assert_eq!(ordinary["kind"], "report", "{}", case["id"]);
            let report: Value =
                serde_json::from_str(ordinary["report_json"].as_str().unwrap()).unwrap();
            assert_eq!(report["effects"], effects);
        }
        remove_profile(&mut timed, effects, effects, true, effects > 0);
        assert_eq!(timed, ordinary, "{}", case["id"]);
    }
}

#[test]
fn task_preparation_times_source_admission_before_vm_start() {
    let mut invalid = start();
    invalid["source"] = json!("x".repeat(16 * 1024 + 1));
    let (mut timed, writes) = run(&[FLAG], &invalid, false);
    assert_eq!(timed["kind"], "error");
    assert_eq!(writes, 0);
    remove_profile(&mut timed, 0, 0, true, false);
}

#[test]
fn profiling_requires_explicit_scalar_selection() {
    let mut wrong = start();
    wrong["agent_worker_version"] = json!(3);
    let (mut refused, writes) = run(&[FLAG], &wrong, false);
    assert_eq!(writes, 0);
    assert_eq!(refused["kind"], "error");
    assert_eq!(refused["agent_worker_version"], 4);
    remove_profile(&mut refused, 0, 0, false, false);
    for args in [
        &[FLAG, "--profile-gui"][..],
        &[FLAG, FLAG],
        &["--profile-operations=v2"],
    ] {
        let result = Command::new(WORKER)
            .args(args)
            .arg("--serve")
            .output()
            .unwrap();
        assert!(!result.status.success());
        assert!(result.stdout.is_empty());
    }
}

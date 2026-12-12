use leselang_vm::{
    embedding::{
        EffectSessionEnd, EffectSessionStatus, Fuel, HostBuilder, HostFailure, Poll, Request,
        ScalarType, ScalarValue, parameter,
    },
    logging::{LogLevel, LogRecord, SessionLog, valid_session_id},
};
use serde_json::{Value, json};
use std::cell::{Cell, RefCell};

fn request(poll: Poll) -> Request {
    match poll {
        Poll::Request(r) => r,
        other => panic!("expected an effect, received {other:?}"),
    }
}

#[test]
fn correlation_labels_are_bounded_and_opaque() {
    for id in ["", "abc def", "path/to/source", "换行", "x\n"] {
        assert!(!valid_session_id(id));
        assert!(SessionLog::new(id, LogLevel::Debug, &|_| {}).is_err());
    }
    assert!(valid_session_id("a_0-F.x"));
    assert!(valid_session_id(&"s".repeat(64)));
    assert!(!valid_session_id(&"s".repeat(65)));
}

#[test]
fn levels_keep_only_observed_boundaries_and_preserve_two_effect_results_and_fuel() {
    let calls = Cell::new(0);
    let mut builder = HostBuilder::new();
    builder
        .register(
            "app.write",
            vec![parameter("text", ScalarType::String)],
            ScalarType::String,
            "edit",
            |_, fuel| {
                fuel.charge(1).unwrap();
                calls.set(calls.get() + 1);
                Ok(ScalarValue::String("sensitive result".into()))
            },
        )
        .unwrap();
    let host = builder.build();
    let grants = ["edit"];
    let program = host.compile_task(
        "fn main(draft: string) = bind(first: app.write(text: draft), body: app.write(text: first))", "main", &grants).unwrap();
    let mut baseline = None;
    for level in [
        None,
        Some(LogLevel::Error),
        Some(LogLevel::Info),
        Some(LogLevel::Debug),
    ] {
        calls.set(0);
        let lines = RefCell::new(Vec::new());
        let sink = |r: LogRecord<'_>| lines.borrow_mut().push(r.to_string());
        let args = vec![(
            "draft".into(),
            ScalarValue::String("sensitive input".into()),
        )];
        let mut session = match level {
            None => host.start_with_arguments(&program, args, &grants, Fuel::new(1000)),
            Some(level) => host.start_with_arguments_logged(
                &program,
                args,
                &grants,
                Fuel::new(1000),
                SessionLog::new("flow_17", level, &sink).unwrap(),
            ),
        }
        .unwrap();
        for _ in 0..2 {
            let r = request(session.poll().unwrap());
            assert!(matches!(session.poll().unwrap(), Poll::Awaiting));
            let authorized = session.authorize(r).unwrap();
            let receipt = session.dispatch(authorized).unwrap();
            session.accept(receipt).unwrap();
        }
        assert!(
            matches!(session.poll().unwrap(), Poll::Value(ScalarValue::String(s)) if s == "sensitive result")
        );
        assert!(matches!(
            session.poll().unwrap(),
            Poll::Terminal(EffectSessionEnd::Completed)
        ));
        assert_eq!(calls.get(), 2);
        assert_eq!(
            session.fuel_remaining(),
            *baseline.get_or_insert(session.fuel_remaining())
        );
        let lines = lines.borrow();
        let records: Vec<Value> = lines
            .iter()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        let count = match level {
            Some(LogLevel::Debug) => 10,
            Some(LogLevel::Info) => 2,
            _ => 0,
        };
        assert_eq!(records.len(), count);
        if count == 0 {
            continue;
        }
        assert_eq!(records[0]["event"], "session_started");
        assert_eq!(records[count - 1]["event"], "session_completed");
        for (i, record) in records.iter().enumerate() {
            let mut expected = json!({"schema_version":1, "kind":"lese_log","level":"info","session_id":"flow_17",
                "event":record["event"],"fuel_remaining":record["fuel_remaining"]});
            if i > 0 && i + 1 < count {
                expected["operation"] = json!("app.write");
                expected["effect_index"] = json!((i - 1) / 4 + 1);
                expected["event"] = json!(
                    [
                        "effect_requested",
                        "effect_authorized",
                        "effect_dispatched",
                        "effect_accepted"
                    ][(i - 1) % 4]
                );
                expected["level"] = json!("debug");
            }
            assert!(record["fuel_remaining"].is_u64());
            assert_eq!(record, &expected);
        }
    }
}

#[test]
fn denied_authorization_and_wrong_result_preserve_side_effects_and_report_recoverable_refusals() {
    let calls = Cell::new(0);
    let mut builder = HostBuilder::new();
    builder
        .register("app.write", vec![], ScalarType::Integer, "edit", |_, _| {
            calls.set(calls.get() + 1);
            Ok(ScalarValue::String("sensitive bad reply".into()))
        })
        .unwrap();
    let host = builder.build();
    let program = host.compile("fn main() = app.write()", &["edit"]).unwrap();
    let lines = RefCell::new(Vec::new());
    let sink = |r: LogRecord<'_>| lines.borrow_mut().push(r.to_string());
    let mut s = host
        .start_logged(
            &program,
            &["edit"],
            Fuel::new(1000),
            SessionLog::new("refused", LogLevel::Warn, &sink).unwrap(),
        )
        .unwrap();
    let r = request(s.poll().unwrap());
    s.set_grants(&[]);
    let r = s.authorize(r).unwrap_err().input;
    assert_eq!(calls.get(), 0);
    s.set_grants(&["edit"]);
    let a = s.authorize(r).unwrap();
    let receipt = s.dispatch(a).unwrap();
    let rejected = s.accept(receipt).unwrap_err();
    assert_eq!(s.status(), EffectSessionStatus::Awaiting);
    assert!(s.cancel());
    assert!(!s.cancel());
    assert!(s.accept(rejected.input).is_err());
    assert_eq!(calls.get(), 1);
    let lines = lines.borrow();
    assert!(!lines.join("").contains("sensitive"));
    let records: Vec<Value> = lines
        .iter()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    assert_eq!(records.len(), 3);
    for (r, (event, stage)) in records.iter().zip([
        ("effect_rejected", "authorize"),
        ("effect_rejected", "accept"),
        ("session_cancelled", "cancel"),
    ]) {
        assert_eq!(r["event"], event);
        assert_eq!(r["stage"], stage);
        assert_eq!(r["level"], "warn");
    }
}

#[test]
fn explicit_cancellation_records_only_the_outstanding_effect() {
    let writes = Cell::new(0);
    let mut builder = HostBuilder::new();
    builder
        .register("app.save", vec![], ScalarType::None, "write", |_, _| {
            writes.set(writes.get() + 1);
            Ok(ScalarValue::None)
        })
        .unwrap();
    let host = builder.build();
    let program = host.compile("fn main() = app.save()", &["write"]).unwrap();
    for stage in ["fresh", "requested", "dispatched", "accepted"] {
        writes.set(0);
        let lines = RefCell::new(Vec::new());
        let sink = |record: LogRecord<'_>| lines.borrow_mut().push(record.to_string());
        let log = SessionLog::new("save", LogLevel::Warn, &sink).unwrap();
        let mut session = host
            .start_logged(&program, &["write"], Fuel::new(100), log)
            .unwrap();
        let mut late = None;
        if stage != "fresh" {
            let r = request(session.poll().unwrap());
            if stage != "requested" {
                let a = session.authorize(r).unwrap();
                let receipt = session.dispatch(a).unwrap();
                if stage == "accepted" {
                    session.accept(receipt).unwrap();
                } else {
                    late = Some(receipt);
                }
            }
        }
        let fuel = session.fuel_remaining();
        assert!(session.cancel());
        if let Some(receipt) = late {
            assert!(session.accept(receipt).is_err());
        }
        assert!(matches!(
            session.poll().unwrap(),
            Poll::Terminal(EffectSessionEnd::Cancelled)
        ));
        assert_eq!(session.fuel_remaining(), fuel);
        assert_eq!(
            writes.get(),
            usize::from(matches!(stage, "dispatched" | "accepted"))
        );
        assert_eq!(lines.borrow().len(), 1);
        let record: Value = serde_json::from_str(&lines.borrow()[0]).unwrap();
        assert_eq!(record["event"], "session_cancelled");
        assert_eq!(record["stage"], "cancel");
        assert_eq!(record["fuel_remaining"], fuel);
        let pending = matches!(stage, "requested" | "dispatched");
        assert_eq!(
            record.get("effect_index"),
            pending.then_some(&json!(1)),
            "{stage}"
        );
        assert_eq!(
            record.get("operation"),
            pending.then_some(&json!("app.save")),
            "{stage}"
        );
    }
}

#[test]
fn uncertain_dispatch_emits_one_failure_and_omits_native_error_details() {
    let mut builder = HostBuilder::new();
    builder
        .register("app.write", vec![], ScalarType::None, "edit", |_, _| {
            Err(HostFailure::Uncertain("sensitive host detail".into()))
        })
        .unwrap();
    let host = builder.build();
    let program = host.compile("fn main() = app.write()", &["edit"]).unwrap();
    let lines = RefCell::new(Vec::new());
    let sink = |r: LogRecord<'_>| lines.borrow_mut().push(r.to_string());
    let mut s = host
        .start_logged(
            &program,
            &["edit"],
            Fuel::new(1000),
            SessionLog::new("failed", LogLevel::Error, &sink).unwrap(),
        )
        .unwrap();
    let r = request(s.poll().unwrap());
    let a = s.authorize(r).unwrap();
    assert!(s.dispatch(a).is_err());
    assert!(matches!(
        s.poll().unwrap(),
        Poll::Terminal(EffectSessionEnd::HostUncertain)
    ));
    let lines = lines.borrow();
    assert_eq!(lines.len(), 1);
    let record: Value = serde_json::from_str(&lines[0]).unwrap();
    assert_eq!(
        record,
        json!({"schema_version":1,"kind":"lese_log","session_id":"failed","level":"error",
        "event":"session_failed","fuel_remaining":s.fuel_remaining(),"stage":"dispatch","effect_index":1,"operation":"app.write"})
    );
}

#[test]
fn unwinding_sink_is_detached_without_interrupting_or_repeating_effects() {
    let calls = Cell::new(0);
    let observations = Cell::new(0);
    let mut builder = HostBuilder::new();
    builder
        .register("app.write", vec![], ScalarType::None, "edit", |_, _| {
            calls.set(calls.get() + 1);
            Ok(ScalarValue::None)
        })
        .unwrap();
    let host = builder.build();
    let program = host.compile("fn main() = app.write()", &["edit"]).unwrap();
    let sink = |r: LogRecord<'_>| {
        observations.set(observations.get() + 1);
        if r.event == "effect_dispatched" {
            panic!("sink disconnected");
        }
    };
    let mut s = host
        .start_logged(
            &program,
            &["edit"],
            Fuel::new(1000),
            SessionLog::new("connected", LogLevel::Debug, &sink).unwrap(),
        )
        .unwrap();
    let r = request(s.poll().unwrap());
    let a = s.authorize(r).unwrap();
    let receipt = s.dispatch(a).unwrap();
    s.accept(receipt).unwrap();
    assert!(matches!(s.poll().unwrap(), Poll::Value(ScalarValue::None)));
    assert_eq!((calls.get(), observations.get()), (1, 4));
}

fn check_sink_payload_cleanup(host_panics: bool, cleanup_panics: bool) {
    use std::panic::{AssertUnwindSafe, catch_unwind, panic_any};
    use std::sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    };

    struct SinkPayload(Arc<AtomicUsize>, bool);
    impl Drop for SinkPayload {
        fn drop(&mut self) {
            self.0.fetch_add(1, Ordering::Relaxed);
            assert!(!self.1, "sink payload cleanup failed");
        }
    }

    let writes = RefCell::new(Vec::new());
    let mut builder = HostBuilder::new();
    builder
        .register(
            "app.write",
            vec![],
            ScalarType::Integer,
            "edit",
            |_, fuel| {
                fuel.charge(7).unwrap();
                writes.borrow_mut().push(73);
                if host_panics {
                    panic_any(73_u64);
                }
                Ok(ScalarValue::Integer(73))
            },
        )
        .unwrap();
    let host = builder.build();
    let program = host.compile("fn main() = app.write()", &["edit"]).unwrap();
    let drops = Arc::new(AtomicUsize::new(0));
    let observations = Cell::new(0);
    let sink = |record: LogRecord<'_>| {
        observations.set(observations.get() + 1);
        if matches!(record.event, "effect_dispatched" | "session_failed") {
            panic_any(SinkPayload(drops.clone(), cleanup_panics));
        }
    };
    let mut session = host
        .start_logged(
            &program,
            &["edit"],
            Fuel::new(100),
            SessionLog::new("cleanup", LogLevel::Debug, &sink).unwrap(),
        )
        .unwrap();
    let work = request(session.poll().unwrap());
    let authorized = session.authorize(work).unwrap();
    let before = session.fuel_remaining();
    let result = catch_unwind(AssertUnwindSafe(|| session.dispatch(authorized)));
    assert_eq!(*writes.borrow(), [73]);
    assert_eq!(session.fuel_remaining(), before - 7);
    assert_eq!(drops.load(Ordering::Relaxed), 1);
    if host_panics {
        assert_eq!(result.unwrap_err().downcast_ref::<u64>(), Some(&73));
        assert!(matches!(
            session.poll().unwrap(),
            Poll::Terminal(EffectSessionEnd::HostUncertain)
        ));
    } else {
        let receipt = result
            .expect("sink cleanup lost a committed receipt")
            .unwrap();
        session.accept(receipt).unwrap();
        assert!(matches!(
            session.poll().unwrap(),
            Poll::Value(ScalarValue::Integer(73))
        ));
    }
    assert!(!session.lease().is_open());
    assert_eq!(*writes.borrow(), [73]);
    assert_eq!(observations.get(), 4);
}

#[test]
fn sink_payload_cleanup_preserves_the_committed_receipt() {
    check_sink_payload_cleanup(false, false);
    check_sink_payload_cleanup(false, true);
}

#[test]
fn sink_payload_cleanup_preserves_the_original_host_panic() {
    check_sink_payload_cleanup(true, true);
}

#[test]
fn sink_payload_cleanup_stops_before_recursive_custom_payload_destruction() {
    struct RepeatingPanic;
    impl Drop for RepeatingPanic {
        fn drop(&mut self) {
            std::panic::panic_any(RepeatingPanic);
        }
    }

    let sink = |_: LogRecord<'_>| -> () { std::panic::panic_any(RepeatingPanic) };
    let log = SessionLog::new("recursive", LogLevel::Debug, &sink).unwrap();
    log.emit(
        leselang_vm::logging::LogEvent::SessionStarted,
        100,
        None,
        None,
    );
    assert!(!log.enabled(LogLevel::Error));
}

#[test]
fn interleaved_sessions_do_not_attribute_a_foreign_request_to_the_receiver() {
    let mut builder = HostBuilder::new();
    for name in ["app.first", "app.second"] {
        builder
            .register(name, vec![], ScalarType::None, "use", |_, _| {
                Ok(ScalarValue::None)
            })
            .unwrap();
    }
    let host = builder.build();
    let first = host.compile("fn main() = app.first()", &["use"]).unwrap();
    let second = host.compile("fn main() = app.second()", &["use"]).unwrap();
    let lines = RefCell::new(Vec::new());
    let sink = |r: LogRecord<'_>| lines.borrow_mut().push(r.to_string());
    let mut a = host
        .start_logged(
            &first,
            &["use"],
            Fuel::new(100),
            SessionLog::new("a", LogLevel::Debug, &sink).unwrap(),
        )
        .unwrap();
    let mut b = host
        .start_logged(
            &second,
            &["use"],
            Fuel::new(100),
            SessionLog::new("b", LogLevel::Debug, &sink).unwrap(),
        )
        .unwrap();
    let r1 = request(a.poll().unwrap());
    let r2 = request(b.poll().unwrap());
    let rejected = b.authorize(r1).unwrap_err();
    for (session, request) in [(&mut a, rejected.input), (&mut b, r2)] {
        let authorized = session.authorize(request).unwrap();
        let receipt = session.dispatch(authorized).unwrap();
        session.accept(receipt).unwrap();
        assert!(matches!(
            session.poll().unwrap(),
            Poll::Value(ScalarValue::None)
        ));
    }
    let lines = lines.borrow();
    let records: Vec<Value> = lines
        .iter()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect();
    let (a, b): (Vec<_>, Vec<_>) = records.iter().partition(|r| r["session_id"] == "a");
    assert_eq!((a.len(), b.len()), (6, 7));
    assert!(
        a.iter()
            .all(|r| r.get("operation").is_none_or(|op| op == "app.first"))
    );
    assert!(
        b.iter()
            .all(|r| r.get("operation").is_none_or(|op| op == "app.second"))
    );
    let refused = b.iter().find(|r| r["event"] == "effect_rejected").unwrap();
    assert_eq!(refused["stage"], "authorize");
    assert!(refused.get("effect_index").is_none() && refused.get("operation").is_none());
}

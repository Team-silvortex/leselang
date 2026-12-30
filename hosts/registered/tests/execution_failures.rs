use leselang_registered_host::{
    Error, ExecutionFailure, ExecutionFailureCode, Scope, Transport,
    logging::{LogLevel, LogRecord, SessionLog},
    prepare_task, run_prepared_registered_task, run_prepared_registered_task_detailed,
    run_registered_v3, run_registered_v3_detailed,
};
use serde_json::{Value, json};

struct EmptyApplication {
    requests: usize,
    transport_error: Option<&'static str>,
}

impl Transport for EmptyApplication {
    fn exchange(&mut self, request: Value) -> Result<Value, String> {
        self.requests += 1;
        if let Some(error) = self.transport_error {
            return Err(error.into());
        }
        assert_eq!(request["operation"], "gui.list");
        Ok(json!({
            "transport_version":1, "window":request["window"], "epoch":request["epoch"],
            "session":request["session"], "request_id":request["request_id"],
            "status":"ok", "value":[], "error":null,
        }))
    }

    fn is_live(&self) -> bool {
        true
    }
}

fn scope() -> Scope {
    Scope {
        window: "failure-test".into(),
        epoch: "fresh".into(),
        session: "one".into(),
    }
}

fn empty() -> EmptyApplication {
    EmptyApplication {
        requests: 0,
        transport_error: None,
    }
}

fn start(mode: &str, source: &str) -> Vec<u8> {
    serde_json::to_vec(&json!({
        "agent_worker_version": 3, "kind": "start", "input_mode": mode,
        "scope": {"window":"editor","epoch":"visit","session":"one"},
        "source": source, "arguments": {}
    }))
    .unwrap()
}

#[test]
fn first_syntax_diagnostic_comes_from_admission_before_any_exchange() {
    let mut app = empty();
    let events = std::cell::Cell::new(0);
    let count = |_: LogRecord<'_>| events.set(events.get() + 1);
    let log = SessionLog::new("admission", LogLevel::Debug, &count).unwrap();
    for mode in ["single_string", "named_strings"] {
        for (source, code, line, column, end) in [
            (
                "fn main() = bind(answer: 42, body: to_string(answer))",
                "LSE1106",
                1,
                52,
                53,
            ),
            ("// 字\r\nfn main() = \"🦀\" Done", "LSE1006", 2, 17, 21),
            ("fn main() = \"草稿🦀\r\n今天\\q完成\"", "LSE1108", 2, 3, 5),
            ("fn main() = 42\n已完成", "LSE0002", 2, 1, 2),
            // Preserve parser order: lexical diagnostics precede earlier syntax faults.
            ("fn main() = to_string(answer)\n已完成", "LSE0002", 2, 1, 2),
            ("fn main() =\r\n", "LSE1109", 2, 1, 1),
        ] {
            let bytes = start(mode, source);
            let legacy = run_registered_v3(&mut app, &bytes).unwrap_err();
            let error = run_registered_v3_detailed(&mut app, &bytes, Some(&log)).unwrap_err();
            assert_eq!(legacy, "syntax rejected");
            assert_eq!(error.to_string(), legacy);
            let (actual, range) = error.first_syntax().expect("first parser diagnostic");
            assert_eq!(actual, code);
            assert_eq!((range.start.line, range.start.column), (line, column));
            assert_eq!((range.end.line, range.end.column), (line, end));
        }
    }
    assert_eq!(events.get(), 0);
    assert_eq!(app.requests, 0);
}

#[test]
fn other_v3_errors_have_no_syntax_location_even_when_the_message_matches() {
    let mut app = empty();
    let rejected = start("single_string", "fn main() = 42\nDone");
    let first = run_registered_v3_detailed(&mut app, &rejected, None).unwrap_err();
    for invalid in [
        b"{}".to_vec(),
        start("wrong_mode", "fn main() = 42\nDone"),
        start("single_string", "fn main(text: string) = text"),
        start("named_strings", "fn main() = unknown()"),
        start("single_string", "fn main() = gui.find(name: \"editor\")"),
    ] {
        let error = run_registered_v3_detailed(&mut app, &invalid, None).unwrap_err();
        assert_eq!(error.first_syntax(), None);
        assert_eq!(
            error.to_string(),
            run_registered_v3(&mut app, &invalid).unwrap_err()
        );
    }
    assert_eq!(app.requests, 0);

    let valid = start("single_string", "fn main() = true");
    app.transport_error = Some("syntax rejected");
    let report = run_registered_v3_detailed(&mut app, &valid, None).unwrap();
    let report: Value = serde_json::from_str(&report).unwrap();
    assert_eq!(report["status"], "failed");
    assert_eq!(report["error"], "syntax rejected");
    assert_eq!(report["possible_partial_effects"], true);
    assert_eq!(app.requests, 1);

    struct ClosedOnRead(bool);
    impl Transport for ClosedOnRead {
        fn exchange(&mut self, _: Value) -> Result<Value, String> {
            self.0 = false;
            Err("syntax rejected".into())
        }
        fn is_live(&self) -> bool {
            self.0
        }
    }
    let mut closed = ClosedOnRead(true);
    let error = run_registered_v3_detailed(&mut closed, &valid, None).unwrap_err();
    assert_eq!(error.to_string(), first.to_string());
    assert_eq!(error.first_syntax(), None);
    let refused = run_registered_v3_detailed(&mut closed, &rejected, None).unwrap_err();
    assert_eq!(refused.first_syntax(), None);
    assert_eq!(first.first_syntax().unwrap().0, "LSE1006");
}

#[test]
fn missing_object_has_typed_failure_and_keeps_the_legacy_error_text() {
    let source = "fn main() = bind(target: gui.find(name: \"missing\"), body: true)";
    let mut detailed = empty();
    let failure = run_prepared_registered_task_detailed(
        &mut detailed,
        scope(),
        prepare_task(source, vec![]).unwrap(),
    )
    .unwrap_err();
    assert_eq!(failure.code(), ExecutionFailureCode::ObjectUnavailable);
    assert_eq!(failure.code().as_str(), "execution_object_unavailable");
    assert_eq!(failure.to_string(), "unknown registered object");
    assert_eq!(
        detailed.requests, 1,
        "only bootstrap; no target or action was sent"
    );
    let mut legacy = empty();
    let old_error =
        run_prepared_registered_task(&mut legacy, scope(), prepare_task(source, vec![]).unwrap())
            .unwrap_err();
    assert_eq!(old_error, failure.to_string());
    assert_eq!(legacy.requests, detailed.requests);
}

#[test]
fn successful_detailed_execution_retains_exact_report_and_fuel() {
    let source = "fn main() = bind(first: gui.list(), body: gui.list())";
    let old =
        run_prepared_registered_task(&mut empty(), scope(), prepare_task(source, vec![]).unwrap())
            .unwrap();
    let detailed = run_prepared_registered_task_detailed(
        &mut empty(),
        scope(),
        prepare_task(source, vec![]).unwrap(),
    )
    .unwrap();
    assert_eq!(detailed, old);
    assert_eq!(detailed["effects"], 2);
    assert!(detailed.get("execution_failure").is_none());
}

// The outer bind and loop consume 6 + 10 * iterations Fuel. At 999 updates
// the body has exactly four units of the original 10,000 left.
fn metered_source(iterations: u32, body: &str) -> String {
    format!(
        "fn main() = bind(a: loop(n: 0, while: lt(left: n, right: {iterations}),
            next: add(left: add(left: add(left: n, right: 1), right: 0), right: 0),
            limit: 1000), body: {body})"
    )
}

fn check_poll_failure(source: &str, code: ExecutionFailureCode, requests: usize) {
    let task = || prepare_task(source, vec![]).unwrap();
    let mut app = empty();
    let failure = run_prepared_registered_task_detailed(&mut app, scope(), task()).unwrap_err();
    assert_eq!(app.requests, requests);
    assert_eq!(failure.to_string(), "language execution failed: External");
    let mut legacy = empty();
    let text = run_prepared_registered_task(&mut legacy, scope(), task()).unwrap_err();
    assert_eq!(text, failure.to_string());
    assert_eq!(legacy.requests, requests);
    assert_eq!(failure.code(), code);
}

#[test]
fn poll_fuel_exhaustion_during_capture_never_dispatches_the_prepared_call() {
    let body = "bind(b: 0, body: bind(items: gui.list(), body: true))";
    let mut app = empty();
    let task = prepare_task(&metered_source(998, body), vec![]).unwrap();
    let report = run_prepared_registered_task_detailed(&mut app, scope(), task).unwrap();
    assert_eq!(report["effects"], 1);
    assert_eq!(report["fuel_remaining"], 4);
    assert_eq!(app.requests, 2);
    check_poll_failure(
        &metered_source(999, body),
        ExecutionFailureCode::FuelExhausted,
        1,
    );
}

#[test]
fn poll_fuel_exhaustion_on_resume_preserves_one_completed_call_without_retry() {
    let source = metered_source(999, "bind(items: gui.list(), body: true)");
    check_poll_failure(&source, ExecutionFailureCode::FuelExhausted, 2);
}

#[test]
fn poll_fuel_exhaustion_in_pure_code_is_distinct_from_reaching_a_loop_limit() {
    // The same opaque legacy error covers both causes.
    check_poll_failure(
        "fn main() = loop(n: 0, while: true, next: n, limit: 1)",
        ExecutionFailureCode::Failed,
        1,
    );
    check_poll_failure(
        &metered_source(1000, "true"),
        ExecutionFailureCode::FuelExhausted,
        1,
    );
}

#[test]
fn poll_fuel_exhaustion_during_argument_copy_stops_before_dispatch() {
    let source = metered_source(999, r#"bind(obj: gui.find(name: "x"), body: true)"#);
    check_poll_failure(&source, ExecutionFailureCode::FuelExhausted, 1);
}

#[test]
fn poll_fuel_exhaustion_inside_an_argument_stops_before_dispatch() {
    let source = metered_source(
        999,
        r#"bind(obj: gui.find(name: bind(x: "x", body: x)), body: true)"#,
    );
    check_poll_failure(&source, ExecutionFailureCode::FuelExhausted, 1);
}

#[test]
fn transport_text_cannot_impersonate_a_native_failure_code() {
    for text in [
        "unknown registered object",
        "host fuel exhausted",
        "execution_cancelled",
    ] {
        let mut application = EmptyApplication {
            requests: 0,
            transport_error: Some(text),
        };
        let failure = run_prepared_registered_task_detailed(
            &mut application,
            scope(),
            prepare_task("fn main() = true", vec![]).unwrap(),
        )
        .unwrap_err();
        assert_eq!(failure.code(), ExecutionFailureCode::Failed);
        assert_eq!(failure.to_string(), text);
        assert_eq!(application.requests, 1);
    }
}

#[test]
fn typed_native_fuel_and_closed_failure_vocabulary_are_independent_of_message_text() {
    assert_eq!(
        ExecutionFailure::from(Error::Fuel).code(),
        ExecutionFailureCode::FuelExhausted
    );
    assert_eq!(
        ExecutionFailure::from(Error::Native("another failure")).code(),
        ExecutionFailureCode::Failed
    );
    assert_eq!(
        ExecutionFailure::from("unknown registered object").code(),
        ExecutionFailureCode::Failed
    );
    assert_eq!(
        ExecutionFailure::from(String::from("host fuel exhausted")).code(),
        ExecutionFailureCode::Failed
    );
    let cases = [
        (ExecutionFailureCode::Failed, "execution_failed"),
        (
            ExecutionFailureCode::ObjectUnavailable,
            "execution_object_unavailable",
        ),
        (
            ExecutionFailureCode::FuelExhausted,
            "execution_fuel_exhausted",
        ),
        (
            ExecutionFailureCode::DeadlineExceeded,
            "execution_deadline_exceeded",
        ),
        (ExecutionFailureCode::ScopeClosed, "execution_scope_closed"),
        (ExecutionFailureCode::Cancelled, "execution_cancelled"),
    ];
    for (code, expected) in cases {
        let failure = ExecutionFailure::new(code, "original error text");
        assert_eq!(failure.code().as_str(), expected);
        assert_eq!(failure.to_string(), "original error text");
    }
}

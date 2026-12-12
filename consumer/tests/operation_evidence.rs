//! Application-local evidence checked independently of the worker protocol.
use std::cell::{Cell, RefCell};
use std::collections::BTreeMap;

use leselang_runtime_core::OptionalStringValue;
use leselang_vm::embedding::{
    EffectSessionEnd, Error, Fuel, Host, HostBuilder, HostFailure, OperationFailure, Poll,
    ScalarType, ScalarValue, Session, parameter,
};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
struct Task {
    source: String,
    grants: Vec<String>,
    receipt_operations: Vec<String>,
}

#[derive(Deserialize)]
struct Job {
    version: String,
    job: String,
    result: String,
}

#[derive(Deserialize)]
struct Case {
    id: String,
    mode: String,
    expected: Value,
}

#[derive(Deserialize)]
struct Fixture {
    schema_version: u32,
    operations: Value,
    #[serde(flatten)]
    main: Task,
    arguments: BTreeMap<String, String>,
    recovery: Task,
    previous: Job,
    current: Job,
    cases: Vec<Case>,
}

struct Application<'f> {
    previous: &'f Job,
    current: &'f Job,
    mode: &'f str,
    saves: RefCell<Vec<(String, u64)>>,
    submissions: Cell<usize>,
    opens: Cell<usize>,
    selected: Cell<Option<&'f Job>>,
}

impl Application<'_> {
    fn host(&self) -> Host<'_> {
        let mut builder = HostBuilder::new();
        builder
            .register_interruptible(
                "documents.save",
                vec![parameter("key", ScalarType::String)],
                ScalarType::Integer,
                "documents.write",
                |args, _| {
                    if self.mode == "interrupt_before_save" {
                        return Err(OperationFailure::interrupt("context_changed"));
                    }
                    let key = args.get("key").unwrap().text().unwrap();
                    let version = self.previous.version.parse::<u64>().unwrap() + 1;
                    self.saves.borrow_mut().push((key.to_string(), version));
                    match self.mode {
                        "interrupt_after_save" => {
                            Err(OperationFailure::interrupt("save_unconfirmed"))
                        }
                        "fail_after_save" => {
                            Err(HostFailure::Uncertain("context_changed".into()).into())
                        }
                        _ => Ok(ScalarValue::Integer(version)),
                    }
                },
            )
            .unwrap();
        builder
            .register_interruptible(
                "jobs.submit",
                vec![parameter("version", ScalarType::Integer)],
                ScalarType::String,
                "jobs.write",
                |args, _| {
                    if self.mode == "interrupt_before_submit" {
                        return Err(OperationFailure::interrupt("context_changed"));
                    }
                    assert_eq!(
                        args.get("version"),
                        Some(&ScalarValue::Integer(self.saves.borrow()[0].1))
                    );
                    self.submissions.set(self.submissions.get() + 1);
                    Ok(ScalarValue::String(self.current.job.clone()))
                },
            )
            .unwrap();
        builder
            .register(
                "jobs.open",
                vec![parameter("job", ScalarType::String)],
                ScalarType::String,
                "jobs.read",
                |args, _| {
                    self.opens.set(self.opens.get() + 1);
                    assert_eq!(
                        args.get("job").unwrap().text(),
                        Some(self.current.job.as_str())
                    );
                    let view = if self.mode == "open_previous" {
                        self.previous
                    } else {
                        self.current
                    };
                    self.selected.set(Some(view));
                    Ok(ScalarValue::String(view.result.clone()))
                },
            )
            .unwrap();
        builder
            .register(
                "documents.lookup",
                vec![parameter("key", ScalarType::String)],
                ScalarType::OptionalString,
                "documents.read",
                |args, _| {
                    let key = args.get("key").unwrap().text().unwrap();
                    let entry = self
                        .saves
                        .borrow()
                        .iter()
                        .find(|(id, _)| id == key)
                        .map(|(_, version)| version.to_string());
                    Ok(ScalarValue::OptionalString(OptionalStringValue(entry)))
                },
            )
            .unwrap();
        builder.build()
    }
}

fn run(
    host: &Host<'_>,
    task: &Task,
    inputs: &BTreeMap<String, String>,
) -> (Option<String>, Value, Value) {
    let grants: Vec<_> = task.grants.iter().map(String::as_str).collect();
    let selected: Vec<_> = task.receipt_operations.iter().map(String::as_str).collect();
    let program = host.compile_task(&task.source, "main", &grants).unwrap();
    let arguments = inputs
        .iter()
        .map(|(k, v)| (k.clone(), ScalarValue::String(v.clone())))
        .collect();
    let mut session = host
        .start_with_arguments(&program, arguments, &grants, Fuel::new(10_000))
        .unwrap();
    session.enable_receipts(&selected).unwrap();
    let result = loop {
        assert!(session.take_receipts().is_none());
        match session.poll().unwrap() {
            Poll::Request(request) => {
                let work = session.authorize(request).unwrap();
                match session.dispatch(work) {
                    Ok(receipt) => session.accept(receipt).unwrap(),
                    Err(error) => {
                        assert!(matches!(
                            error.error,
                            Error::Host(HostFailure::Uncertain(_))
                        ));
                        assert!(matches!(
                            session.poll(),
                            Ok(Poll::Terminal(EffectSessionEnd::HostUncertain))
                        ));
                        assert!(session.take_receipts().is_none());
                        let reason = session.interruption().map(|r| {
                            json!({
                                "operation": r.operation,
                                "request_id": r.request_id,
                                "code": r.code,
                            })
                        });
                        return (None, Value::Null, json!(reason));
                    }
                }
            }
            Poll::Value(value) => break value.text().map(str::to_owned),
            other => panic!("unexpected poll: {other:?}"),
        }
    };
    let receipts: Vec<_> = session
        .take_receipts()
        .unwrap()
        .into_iter()
        .map(|r| {
            json!({
                "operation": r.operation,
                "request_id": r.request_id,
                "value": r.value,
            })
        })
        .collect();
    assert!(session.interruption().is_none());
    (result, Value::Array(receipts), Value::Null)
}

#[test]
fn shared_operation_evidence_verifies_the_selected_version_job_and_result() {
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../fixtures/application-operations/operation-evidence.json"
    ))
    .unwrap();
    assert_eq!(fixture.schema_version, 1);
    for case in &fixture.cases {
        let app = Application {
            current: &fixture.current,
            previous: &fixture.previous,
            mode: &case.mode,
            saves: RefCell::default(),
            submissions: Cell::default(),
            opens: Cell::default(),
            selected: Cell::default(),
        };
        let host = app.host();
        let description = host.describe();
        let operations: Vec<_> = description
            .operations()
            .iter()
            .map(|op| {
                let params: BTreeMap<_, _> = op
                    .parameters()
                    .iter()
                    .map(|p| (&p.name, p.domain.iter().next().unwrap()))
                    .collect();
                json!({
                    "name": op.name(),
                    "parameters": params,
                    "result": op.result_type(),
                    "capability": op.required_capability(),
                })
            })
            .collect();
        assert_eq!(fixture.operations, Value::Array(operations));
        let (result, receipts, interruption) = run(&host, &fixture.main, &fixture.arguments);
        let selected = app.selected.get();
        let outcome = match selected {
            Some(job)
                if receipts[0]["value"] == job.version
                    && receipts[1]["value"] == job.job
                    && result.as_deref() == Some(job.result.as_str()) =>
            {
                "verified"
            }
            Some(_) => "verification_failed",
            None => "failed",
        };
        let (lookup_result, lookup_receipts, reason) =
            run(&host, &fixture.recovery, &fixture.arguments);
        assert_eq!(reason, Value::Null);
        let observed = json!({
            "outcome": outcome,
            "result": result,
            "receipts": receipts,
            "interruption": interruption,
            "writes": app.saves.borrow().len(),
            "jobs": app.submissions.get(),
            "opens": app.opens.get(),
            "selected_job": selected.map(|j| &j.job),
            "lookup_receipts": lookup_receipts,
            "lookup_result": lookup_result,
        });
        assert_eq!(observed, case.expected, "{}", case.id);
        println!(
            "\nLESE_OPERATION_EVIDENCE {}",
            json!({"id": case.id, "observed": observed})
        );
    }
}

#[test]
fn explicit_interruption_is_independent_of_collection_and_requires_a_public_identifier() {
    for code in [
        "",
        "body",
        "true",
        "false",
        "fn",
        "none",
        "_lese_internal",
        "saved.elsewhere",
        "private text",
        "1bad",
        "长度",
        &"x".repeat(65),
        "_aborted_2",
        &"A".repeat(64),
    ] {
        let mut builder = HostBuilder::new();
        builder
            .register_interruptible("doc.touch", vec![], ScalarType::None, "write", |_, _| {
                Err(OperationFailure::interrupt(code))
            })
            .unwrap();
        let host = builder.build();
        let program = host
            .compile_task("fn main() = doc.touch()", "main", &["write"])
            .unwrap();
        let mut session = host.start(&program, &["write"], Fuel::new(100)).unwrap();
        let Poll::Request(request) = session.poll().unwrap() else {
            panic!()
        };
        let work = session.authorize(request).unwrap();
        let failure = session.dispatch(work).unwrap_err();
        assert!(
            matches!(failure.error, Error::Host(HostFailure::Uncertain(ref message)) if message == "operation_failed")
        );
        assert!(matches!(
            session.poll(),
            Ok(Poll::Terminal(EffectSessionEnd::HostUncertain))
        ));
        let allowed = code == "_aborted_2" || code.len() == 64;
        assert_eq!(
            session.interruption().map(|reason| reason.code.as_str()),
            allowed.then_some(code)
        );
        assert!(session.take_receipts().is_none());
    }
}

#[test]
fn selection_is_validated_before_the_first_request_and_disabled_by_default() {
    let mut builder = HostBuilder::new();
    builder
        .register("doc.ok", vec![], ScalarType::Boolean, "read", |_, _| {
            Ok(ScalarValue::Boolean(true))
        })
        .unwrap();
    builder
        .register("doc.id", vec![], ScalarType::String, "read", |_, _| {
            Ok(ScalarValue::String("selected".into()))
        })
        .unwrap();
    let host = builder.build();
    let program = host
        .compile_task(
            "fn main() = bind(ok: doc.ok(), body: doc.id())",
            "main",
            &["read"],
        )
        .unwrap();
    for selected in [false, true] {
        let mut session = host.start(&program, &["read"], Fuel::new(100)).unwrap();
        if selected {
            for invalid in [&["doc.id", "doc.id"][..], &["doc.unknown"], &["doc.ok"]] {
                assert!(session.enable_receipts(invalid).is_err());
            }
            session.enable_receipts(&["doc.id"]).unwrap();
            assert!(session.enable_receipts(&[]).is_err());
        }
        while let Poll::Request(request) = session.poll().unwrap() {
            assert!(session.enable_receipts(&[]).is_err());
            let work = session.authorize(request).unwrap();
            let receipt = session.dispatch(work).unwrap();
            session.accept(receipt).unwrap();
        }
        let receipts = session.take_receipts();
        assert_eq!(receipts.is_some(), selected);
        if let Some(rows) = receipts {
            assert_eq!(rows.len(), 1);
            assert_eq!(rows[0].operation, "doc.id");
            assert_eq!(rows[0].request_id, 2);
            assert_eq!(rows[0].value.as_deref(), Some("selected"));
        }
    }
}

#[test]
fn only_accepted_replies_in_the_completed_session_reach_the_verifier() {
    let writes = Cell::new(0u64);
    let mut builder = HostBuilder::new();
    builder
        .register("doc.save", vec![], ScalarType::Integer, "write", |_, _| {
            writes.set(writes.get() + 1);
            Ok(ScalarValue::Integer(writes.get()))
        })
        .unwrap();
    let host = builder.build();
    let program = host
        .compile_task("fn main() = doc.save()", "main", &["write"])
        .unwrap();
    let start = || host.start(&program, &["write"], Fuel::new(100)).unwrap();
    let save = |session: &mut Session<'_, '_, '_>| {
        let Poll::Request(request) = session.poll().unwrap() else {
            panic!()
        };
        let work = session.authorize(request).unwrap();
        session.dispatch(work).unwrap()
    };
    let mut first = start();
    let mut second = start();
    first.enable_receipts(&["doc.save"]).unwrap();
    second.enable_receipts(&["doc.save"]).unwrap();
    let receipt = save(&mut first);
    let other = save(&mut second);
    let foreign = first.accept(other).unwrap_err();
    assert!(first.take_receipts().is_none());
    first.set_grants(&[]);
    let revoked = first.accept(receipt).unwrap_err();
    assert!(first.take_receipts().is_none());
    first.set_grants(&["write"]);
    first.accept(revoked.input).unwrap();
    assert!(first.take_receipts().is_none());
    second.accept(foreign.input).unwrap();
    assert!(second.cancel());
    assert!(second.take_receipts().is_none());
    assert!(matches!(
        first.poll(),
        Ok(Poll::Value(ScalarValue::Integer(1)))
    ));
    let receipts = first.take_receipts().expect("completed receipt evidence");
    assert_eq!(receipts.len(), 1);
    assert_eq!(receipts[0].value.as_deref(), Some("1"));
    assert!(first.take_receipts().is_none());
    assert_eq!(writes.get(), 2);
}

//! An application owns the jobs. Each open window gets a fresh embedding session.
use std::cell::{Cell, RefCell};

use leselang_runtime_core::OptionalStringValue;
use leselang_vm::embedding::{
    Arguments, AuthorizedRequest, EffectSessionEnd, Error, Fuel, Host, HostBuilder, HostFailure,
    Poll, Program, ScalarType, ScalarValue, Session, diagnostics, parameter,
};
use serde::Deserialize;
use serde_json::{Value, json};

const SUBMIT: &[&str] = &["jobs.submit"];
const READ: &[&str] = &["jobs.read"];

#[derive(Deserialize)]
struct Intent {
    key: String,
    value: String,
    result: Option<String>,
}

#[derive(Deserialize)]
struct Sources {
    submit: String,
    lookup: String,
    observe: String,
}

#[derive(Deserialize)]
struct Fixture {
    sources: Sources,
    previous: Intent,
    current: Intent,
    unknown_key: String,
    unknown_receipt: String,
}

fn fixture() -> Fixture {
    serde_json::from_str(include_str!(
        "../../fixtures/application-operations/receipt-jobs.json"
    ))
    .unwrap()
}

enum Status {
    Queued,
    Running,
    Succeeded(String),
    Failed,
}

struct Job {
    key: String,
    input: String,
    receipt: String,
    status: Status,
}

impl Job {
    fn snapshot(&self) -> Value {
        let (status, result) = match &self.status {
            Status::Queued => ("queued", None),
            Status::Running => ("running", None),
            Status::Succeeded(value) => ("succeeded", Some(value)),
            Status::Failed => ("failed", None),
        };
        json!({ "receipt": self.receipt, "status": status, "result": result })
    }
}

#[derive(Default)]
struct Jobs {
    entries: RefCell<Vec<Job>>,
    submit_calls: Cell<usize>,
    read_calls: Cell<usize>,
}

impl Jobs {
    fn submit(&self, key: &str, input: &str) -> Result<String, HostFailure> {
        self.submit_calls.set(self.submit_calls.get() + 1);
        if key.is_empty() {
            return Err(HostFailure::Failed("invalid_job_intent".into()));
        }
        let mut entries = self.entries.borrow_mut();
        if let Some(job) = entries.iter().find(|job| job.key == key) {
            if job.input == input {
                return Ok(job.receipt.clone());
            }
            return Err(HostFailure::Failed("intent_conflict".into()));
        }
        let receipt = format!("run-{}", entries.len() + 1);
        entries.push(Job {
            key: key.into(),
            input: input.into(),
            receipt: receipt.clone(),
            status: Status::Queued,
        });
        Ok(receipt)
    }

    fn receipt_for(&self, key: &str) -> Option<String> {
        self.entries
            .borrow()
            .iter()
            .find(|job| job.key == key)
            .map(|job| job.receipt.clone())
    }

    // The application runner can make progress while every VM window is closed.
    fn set_status(&self, receipt: &str, status: Status) {
        let mut entries = self.entries.borrow_mut();
        let job = entries
            .iter_mut()
            .find(|job| job.receipt == receipt)
            .unwrap();
        job.status = status;
    }

    fn host(&self) -> Host<'_> {
        let mut builder = HostBuilder::new();
        builder
            .register(
                "jobs.submit",
                vec![
                    parameter("key", ScalarType::String),
                    parameter("value", ScalarType::String),
                ],
                ScalarType::String,
                "jobs.submit",
                |args, _| {
                    self.submit(text(args, "key"), text(args, "value"))
                        .map(ScalarValue::String)
                },
            )
            .unwrap();
        builder
            .register(
                "jobs.lookup",
                vec![parameter("key", ScalarType::String)],
                ScalarType::OptionalString,
                "jobs.read",
                |args, _| {
                    self.read_calls.set(self.read_calls.get() + 1);
                    let receipt = self.receipt_for(text(args, "key"));
                    Ok(ScalarValue::OptionalString(OptionalStringValue(receipt)))
                },
            )
            .unwrap();
        builder
            .register(
                "jobs.observe",
                vec![parameter("receipt", ScalarType::String)],
                ScalarType::OptionalString,
                "jobs.read",
                |args, _| {
                    self.read_calls.set(self.read_calls.get() + 1);
                    let receipt = text(args, "receipt");
                    let snapshot = self
                        .entries
                        .borrow()
                        .iter()
                        .find(|job| job.receipt == receipt)
                        .map(|job| job.snapshot().to_string());
                    Ok(ScalarValue::OptionalString(OptionalStringValue(snapshot)))
                },
            )
            .unwrap();
        builder.build()
    }
}

fn text<'a>(args: &'a Arguments, name: &str) -> &'a str {
    let Some(ScalarValue::String(text)) = args.get(name) else {
        panic!("missing {name}")
    };
    text
}

fn start<'p, 'h, 'a>(
    host: &'h Host<'a>,
    program: &'p Program,
    args: &[(&str, &str)],
    grants: &[&str],
) -> Session<'p, 'h, 'a> {
    let inputs = args
        .iter()
        .map(|&(name, value)| (name.into(), ScalarValue::String(value.into())))
        .collect();
    host.start_with_arguments(program, inputs, grants, Fuel::new(10_000))
        .unwrap()
}

fn authorize(session: &mut Session<'_, '_, '_>, name: &str) -> AuthorizedRequest {
    let Poll::Request(request) = session.poll().unwrap() else {
        panic!("expected {name}")
    };
    assert_eq!(request.operation(), name);
    session.authorize(request).unwrap()
}

fn complete(mut session: Session<'_, '_, '_>, name: &str) -> ScalarValue {
    let work = authorize(&mut session, name);
    let reply = session.dispatch(work).unwrap();
    session.accept(reply).unwrap();
    let Poll::Value(value) = session.poll().unwrap() else {
        panic!("expected final value")
    };
    value
}

fn read(host: &Host<'_>, program: &Program, name: &str, arg: (&str, &str)) -> Option<String> {
    let value = complete(start(host, program, &[arg], READ), name);
    let ScalarValue::OptionalString(OptionalStringValue(text)) = value else {
        panic!("invalid result")
    };
    text
}

#[test]
fn a_lost_submission_is_reconciled_in_a_fresh_read_only_window() {
    let f = fixture();
    let jobs = Jobs::default();
    let input = [
        ("key", f.current.key.as_str()),
        ("value", f.current.value.as_str()),
    ];
    let old_receipt = {
        let host = jobs.host();
        let submit = host
            .compile_task(&f.sources.submit, "main", SUBMIT)
            .unwrap();
        let earlier = [
            ("key", f.previous.key.as_str()),
            ("value", f.previous.value.as_str()),
        ];
        let ScalarValue::String(old) =
            complete(start(&host, &submit, &earlier, SUBMIT), "jobs.submit")
        else {
            panic!("missing previous receipt")
        };
        jobs.set_status(&old, Status::Running);
        jobs.set_status(&old, Status::Succeeded(f.previous.result.clone().unwrap()));

        let mut interrupted = start(&host, &submit, &input, SUBMIT);
        let work = authorize(&mut interrupted, "jobs.submit");
        drop(interrupted.dispatch(work).unwrap()); // Job committed, receipt never accepted.
        assert!(matches!(interrupted.poll().unwrap(), Poll::Awaiting));
        assert!(interrupted.cancel());
        assert!(matches!(
            interrupted.poll().unwrap(),
            Poll::Terminal(EffectSessionEnd::Cancelled)
        ));
        old
    };

    // Only the application is alive at this point. Advance the submitted job
    // before constructing a replacement bridge or granting the next read.
    let running_receipt = jobs.receipt_for(&f.current.key).unwrap();
    jobs.set_status(&running_receipt, Status::Running);
    let host = jobs.host();
    let (lookup, observe, submit) = host.with_compiler(|compiler| {
        let lookup = compiler
            .compile_task(&f.sources.lookup, "main", READ)
            .unwrap();
        let denied = compiler
            .compile_task(&f.sources.observe, "main", SUBMIT)
            .err()
            .expect("the earlier read grant cannot authorize this compilation");
        assert_eq!(
            diagnostics::compile(&denied)[0].kind,
            diagnostics::DiagnosticKind::CapabilityDenied
        );
        let observe = compiler
            .compile_task(&f.sources.observe, "main", READ)
            .unwrap();
        let submit = compiler
            .compile_task(&f.sources.submit, "main", SUBMIT)
            .unwrap();
        (lookup, observe, submit)
    });
    assert_eq!((jobs.submit_calls.get(), jobs.read_calls.get()), (2, 0));
    let key = ("key", f.current.key.as_str());
    assert!(start(&host, &lookup, &[key], &[]).poll().is_err());
    assert!(start(&host, &submit, &input, READ).poll().is_err());
    let receipt = read(&host, &lookup, "jobs.lookup", key).unwrap();
    assert_eq!(receipt, running_receipt);
    assert_ne!(receipt, old_receipt);
    assert_ne!(receipt, f.current.key);
    let snapshot = |receipt: &str| {
        let data = read(&host, &observe, "jobs.observe", ("receipt", receipt))?;
        Some(serde_json::from_str::<Value>(&data).unwrap())
    };
    assert_eq!(
        read(&host, &lookup, "jobs.lookup", ("key", &f.unknown_key)),
        None
    );
    assert_eq!(snapshot(&f.unknown_receipt), None);
    assert_eq!(
        snapshot(&receipt),
        Some(json!({"receipt":receipt,"status":"running","result":null}))
    );
    jobs.set_status(&receipt, Status::Failed);
    assert_eq!(
        snapshot(&receipt),
        Some(json!({"receipt":receipt,"status":"failed","result":null}))
    );
    assert_eq!(
        snapshot(&old_receipt),
        Some(json!({"receipt":old_receipt,"status":"succeeded","result":f.previous.result}))
    );
    assert_eq!(jobs.submit_calls.get(), 2);
    assert_eq!(jobs.read_calls.get(), 6);
    assert_eq!(jobs.entries.borrow().len(), 2);
}

#[test]
fn a_lost_request_has_no_receipt_and_reconciliation_never_submits() {
    let f = fixture();
    let jobs = Jobs::default();
    let host = jobs.host();
    let submit = host
        .compile_task(&f.sources.submit, "main", SUBMIT)
        .unwrap();
    let lookup = host.compile_task(&f.sources.lookup, "main", READ).unwrap();
    let key = ("key", f.current.key.as_str());
    let input = [key, ("value", f.current.value.as_str())];
    let mut interrupted = start(&host, &submit, &input, SUBMIT);
    drop(authorize(&mut interrupted, "jobs.submit"));
    assert!(interrupted.cancel());
    assert_eq!(read(&host, &lookup, "jobs.lookup", key), None);
    assert_eq!(jobs.submit_calls.get(), 0);
    assert!(jobs.entries.borrow().is_empty());
}

#[test]
fn an_intent_key_remains_bound_to_the_original_submission() {
    let f = fixture();
    let jobs = Jobs::default();
    let host = jobs.host();
    let submit = host
        .compile_task(&f.sources.submit, "main", SUBMIT)
        .unwrap();
    let key = ("key", f.current.key.as_str());
    let input = [key, ("value", f.current.value.as_str())];
    let first = complete(start(&host, &submit, &input, SUBMIT), "jobs.submit");
    assert_eq!(
        complete(start(&host, &submit, &input, SUBMIT), "jobs.submit"),
        first
    );
    let ScalarValue::String(receipt) = first else {
        panic!("missing receipt")
    };
    let observe = host.compile_task(&f.sources.observe, "main", READ).unwrap();
    let queued = read(&host, &observe, "jobs.observe", ("receipt", &receipt)).unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&queued).unwrap(),
        json!({"receipt":receipt,"status":"queued","result":null})
    );
    let mut changed = start(&host, &submit, &[key, ("value", &f.previous.value)], SUBMIT);
    let work = authorize(&mut changed, "jobs.submit");
    assert!(matches!(changed.dispatch(work).unwrap_err().error,
        Error::Host(HostFailure::Failed(reason)) if reason == "intent_conflict"));
    assert_eq!(jobs.entries.borrow().len(), 1);
    assert_eq!(jobs.entries.borrow()[0].input, f.current.value);
}

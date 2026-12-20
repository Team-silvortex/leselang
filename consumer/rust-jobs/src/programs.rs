//! Compile the same fixed Lese sources as the JavaScript job window.
//! Compiled programs stay local. Each Effect has its own session and live grant.
use crate::{
    Result,
    pipe::Boundary,
    store::{Mode, Store},
};
use leselang_runtime_core::OptionalStringValue;
use leselang_vm::embedding::{
    Arguments, Fuel, Host, HostBuilder, HostFailure, Poll, Program, ScalarType, ScalarValue,
    parameter,
};
use leselang_vm::logging::SessionLog;
use serde_json::Value;

const SOURCES: &str = include_str!("../../../fixtures/application-operations/receipt-jobs.json");

pub struct Programs<'a> {
    host: Host<'a>,
    pub submit: Option<Program>,
    pub lookup: Program,
    pub goal: Option<Program>,
    pub observe: Program,
}

fn text<'a>(args: &'a Arguments, field: &str) -> std::result::Result<&'a str, HostFailure> {
    args.get(field)
        .and_then(ScalarValue::text)
        .ok_or_else(|| HostFailure::Failed("invalid job argument".into()))
}

impl<'a> Programs<'a> {
    pub fn compile(store: &'a Store) -> Result<Self> {
        let mut builder = HostBuilder::new();
        if store.mode != Mode::Recover {
            builder.register(
                "jobs.submit",
                vec![
                    parameter("key", ScalarType::String),
                    parameter("value", ScalarType::String),
                ],
                ScalarType::String,
                "jobs.submit",
                |args, fuel| {
                    fuel.charge(1)
                        .map_err(|_| HostFailure::Failed("fuel exhausted".into()))?;
                    store
                        .submit(text(args, "key")?, text(args, "value")?)
                        .map(ScalarValue::String)
                        .map_err(|_| HostFailure::Failed("submission failed".into()))
                },
            )?;
        }
        builder.register(
            "jobs.lookup",
            vec![parameter("key", ScalarType::String)],
            ScalarType::OptionalString,
            "jobs.read",
            |args, fuel| {
                fuel.charge(1)
                    .map_err(|_| HostFailure::Failed("fuel exhausted".into()))?;
                let value = store
                    .lookup(text(args, "key")?)
                    .map_err(|_| HostFailure::Failed("lookup failed".into()))?;
                Ok(ScalarValue::OptionalString(OptionalStringValue(value)))
            },
        )?;
        builder.register(
            "jobs.observe",
            vec![parameter("receipt", ScalarType::String)],
            ScalarType::OptionalString,
            "jobs.read",
            |args, fuel| {
                fuel.charge(1)
                    .map_err(|_| HostFailure::Failed("fuel exhausted".into()))?;
                let record = store
                    .observe(text(args, "receipt")?)
                    .map_err(|_| HostFailure::Failed("observation failed".into()))?;
                Ok(ScalarValue::OptionalString(OptionalStringValue(
                    record.map(|v| v.to_string()),
                )))
            },
        )?;
        let goals = store.supports_goal()?;
        if goals {
            builder.register(
                "jobs.goal",
                vec![parameter("key", ScalarType::String)],
                ScalarType::String,
                "jobs.read",
                |args, fuel| {
                    fuel.charge(1)
                        .map_err(|_| HostFailure::Failed("fuel exhausted".into()))?;
                    let snapshot = store
                        .goal(text(args, "key")?)
                        .map_err(|_| HostFailure::Failed("goal unavailable".into()))?;
                    Ok(ScalarValue::String(snapshot.to_string()))
                },
            )?;
        }
        let host = builder.build();
        let fixture: Value = serde_json::from_str(SOURCES)?;
        let compile = |name: &str, capability: &str| -> Result<Program> {
            let source = fixture["sources"][name]
                .as_str()
                .ok_or("missing job source")?;
            Ok(host.compile_task(source, "main", &[capability])?)
        };
        let submit = (store.mode != Mode::Recover)
            .then(|| compile("submit", "jobs.submit"))
            .transpose()?;
        let lookup = compile("lookup", "jobs.read")?;
        let goal = goals.then(|| compile("goal", "jobs.read")).transpose()?;
        let observe = compile("observe", "jobs.read")?;
        Ok(Self {
            host,
            submit,
            lookup,
            goal,
            observe,
        })
    }

    pub fn run(
        &self,
        program: &Program,
        capability: &str,
        inputs: &[(&str, &str)],
        log: Option<SessionLog>,
        mut check: impl FnMut(Boundary) -> Result<()>,
    ) -> Result<ScalarValue> {
        let args = inputs
            .iter()
            .map(|(name, value)| (name.to_string(), ScalarValue::String(value.to_string())))
            .collect();
        let fuel = Fuel::new(1000);
        let mut session = if let Some(log) = log {
            self.host
                .start_with_arguments_logged(program, args, &[capability], fuel, log)?
        } else {
            self.host
                .start_with_arguments(program, args, &[capability], fuel)?
        };
        let Poll::Request(request) = session.poll()? else {
            return Err("missing job request".into());
        };
        let operation = request.operation().to_owned();
        let authorized = session.authorize(request)?;
        if operation == "jobs.submit" {
            check(Boundary::Hold("before-submit"))?;
        }
        check(Boundary::Authorize(&operation))?;
        let receipt = session.dispatch(authorized)?;
        if operation == "jobs.submit" {
            check(Boundary::Hold("after-commit"))?;
        }
        session.accept(receipt)?;
        let Poll::Value(value) = session.poll()? else {
            return Err("expected exactly one job Effect".into());
        };
        Ok(value)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recovered_vm_has_no_submit_operation_even_with_extra_grants() -> Result<()> {
        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)?
            .as_nanos();
        let path =
            std::env::temp_dir().join(format!("lese-jobs-{}-{nonce}.sqlite", std::process::id()));
        let writer = Store::create(&path, 1)?;
        writer.record("reserved", "{}", false, None)?;
        drop(writer);
        let store = Store::recover(&path)?;
        let programs = Programs::compile(&store)?;
        let operations = programs
            .host
            .describe()
            .operations()
            .iter()
            .map(|op| op.name())
            .collect::<Vec<_>>();
        assert_eq!(operations, ["jobs.lookup", "jobs.observe"]);
        let fixture: Value = serde_json::from_str(SOURCES)?;
        let source = fixture["sources"]["submit"].as_str().unwrap();
        assert!(
            programs
                .host
                .compile_task(source, "main", &["jobs.submit", "jobs.read"])
                .is_err()
        );
        assert!(store.record("second", "{}", false, None).is_err());
        drop(programs);
        drop(store);
        std::fs::remove_file(path)?;
        Ok(())
    }
}

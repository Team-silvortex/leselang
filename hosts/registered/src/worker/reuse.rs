//! Endpoint-bound sequential scalar workers. Only v2 can keep a compiled program.
use super::{
    Pending, START_LIMIT, StdioTransport, TERMINAL_LIMIT, WIRE_LIMIT, WorkerFailure, challenge,
    deliver, encode_report, error_message, operations, read_record,
};
use crate::Transport;
use serde_json::{Value, json};
use std::{
    cell::RefCell,
    collections::BTreeSet,
    io::{BufRead, ErrorKind},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
};

const MAX_STARTS: usize = 64;

#[derive(Clone, Copy)]
pub(super) enum Mode {
    Fresh = 1,
    Compiled = 2,
}

pub(super) fn read_start(
    reader: &mut impl BufRead,
    #[cfg(feature = "bench-exchange")] clock: Option<&super::exchange_bench::Clock>,
) -> Result<Value, String> {
    #[cfg(feature = "bench-exchange")]
    if let Some(clock) = clock.filter(|clock| clock.invocations) {
        return super::json_lines::read_with(reader, START_LIMIT, |bytes| clock.decode(bytes));
    }
    read_record(reader, START_LIMIT)
}

// The reader may already be waiting when the VM finishes. Select the envelope
// limit only when input arrives. Each new start slot opens before its challenge
// is published and can be consumed once.
pub(super) fn read_next(
    reader: &mut impl BufRead,
    restart: &AtomicBool,
    pending: &Mutex<Option<Pending>>,
    #[cfg(feature = "bench-exchange")] clock: Option<&super::exchange_bench::Clock>,
) -> Result<Option<Value>, String> {
    let eof = loop {
        match reader.fill_buf() {
            Ok(bytes) => break bytes.is_empty(),
            Err(error) if error.kind() == ErrorKind::Interrupted => continue,
            Err(error) => return Err(format!("read JSON record: {error}")),
        }
    };
    if restart.swap(false, Ordering::Acquire) {
        if eof {
            Ok(None)
        } else {
            read_start(
                reader,
                #[cfg(feature = "bench-exchange")]
                clock,
            )
            .map(Some)
        }
    } else {
        #[cfg(feature = "bench-exchange")]
        if let Some(clock) = clock {
            let reply =
                super::json_lines::read_with(reader, WIRE_LIMIT, |bytes| clock.decode(bytes))?;
            return deliver(pending, reply).map(Some);
        }
        deliver(pending, read_record(reader, WIRE_LIMIT)?).map(Some)
    }
}

struct Completion {
    scope: Value,
    report_json: String,
    compilation: Option<&'static str>,
}

// Keep the original sorted field order without building a second JSON tree.
#[derive(serde::Serialize)]
struct Report<'a> {
    agent_worker_version: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    compilation: Option<&'static str>,
    kind: &'static str,
    next_challenge: &'a str,
    report_json: String,
    scope: Value,
}

#[derive(Default)]
struct Sequence {
    first_scope: Option<Value>,
    sessions: BTreeSet<String>,
}

impl Sequence {
    fn run<'t>(
        &mut self,
        mut transport: &'t StdioTransport,
        token: &str,
        executor: Option<&mut operations::Executor<'_, &'t StdioTransport>>,
    ) -> Result<Option<Completion>, WorkerFailure> {
        let Some(mut start) = transport.initial()? else {
            return Ok(None);
        };
        #[cfg(feature = "bench-exchange")]
        if let Some(probe) = &transport.probe {
            probe.start()?;
        }
        if start["profile"] != "lese.operations" {
            return Err("worker reuse requires lese.operations".into());
        }
        let supplied = start
            .as_object_mut()
            .and_then(|fields| fields.remove("start_challenge"));
        if supplied.as_ref().and_then(Value::as_str) != Some(token) {
            return Err("invalid worker start challenge".into());
        }
        let scope = start["scope"].clone();
        let first = self.first_scope.get_or_insert_with(|| scope.clone());
        if scope["window"] != first["window"]
            || scope["epoch"] != first["epoch"]
            || !self.sessions.insert(
                scope["session"]
                    .as_str()
                    .ok_or("invalid worker session")?
                    .into(),
            )
        {
            return Err("foreign or reused worker scope".into());
        }
        let (report, compilation) = match executor {
            Some(executor) => {
                let (report, status) = executor.run(transport, start, None, None)?;
                (report, Some(status))
            }
            None => (
                operations::execute(&mut transport, start, None, None)?,
                None,
            ),
        };
        if !transport.is_live() {
            return Err("worker connection closed before report delivery".into());
        }
        Ok(Some(Completion {
            scope,
            report_json: encode_report(&report)?,
            compilation,
        }))
    }
}

pub(super) fn serve(
    mode: Mode,
    #[cfg(feature = "bench-exchange")] measure: Option<super::exchange_bench::Mode>,
) -> Result<(), String> {
    let restart = Arc::new(AtomicBool::new(false));
    let mut transport = StdioTransport::open(
        Some(restart.clone()),
        #[cfg(feature = "bench-exchange")]
        measure,
    );
    transport.version = operations::WORKER_VERSION;
    let mut token = challenge()?;
    transport.write(
        json!({"agent_worker_version":transport.version,"kind":"operations_ready",
        "reuse_version":mode as u8,"challenge":token}),
        WIRE_LIMIT,
    )?;
    let mut sequence = Sequence::default();
    let active = RefCell::new(None);
    let mut executor = matches!(mode, Mode::Compiled).then(|| operations::Executor::new(&active));
    for _ in 0..MAX_STARTS {
        let completion = match sequence.run(&transport, &token, executor.as_mut()) {
            Ok(Some(completion)) => completion,
            Ok(None) => break,
            Err(error) => {
                transport.retire();
                transport.send_failure(&error, None);
                return Err(format!(
                    "{}; outcome may be partial; no retry",
                    error_message(&error.message)
                ));
            }
        };
        token = challenge()?;
        restart.store(true, Ordering::Release);
        let frame = Report {
            agent_worker_version: transport.version,
            compilation: completion.compilation,
            kind: "report",
            next_challenge: &token,
            report_json: completion.report_json,
            scope: completion.scope,
        };
        let bytes = super::encode_frame(&frame, TERMINAL_LIMIT)?;
        #[cfg(feature = "bench-exchange")]
        let queued = transport
            .probe
            .as_ref()
            .filter(|p| p.clock.invocations)
            .map(|p| (p, std::time::Instant::now()));
        transport.outgoing.write(bytes, super::TIMEOUT)?;
        #[cfg(feature = "bench-exchange")]
        if let Some((probe, queued)) = queued {
            probe.report(queued)?;
        }
    }
    transport.retire();
    #[cfg(feature = "bench-exchange")]
    if let Some(probe) = &transport.probe {
        probe.emit()?;
    }
    Ok(())
}

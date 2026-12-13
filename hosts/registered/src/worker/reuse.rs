//! Only the process and pipes survive a successful operation task.
use super::{
    Pending, START_LIMIT, StdioTransport, TERMINAL_LIMIT, WIRE_LIMIT, WorkerFailure, challenge,
    deliver, encode_report, error_message, operations, read_record,
};
use crate::Transport;
use serde_json::{Value, json};
use std::{
    collections::BTreeSet,
    io::{BufRead, ErrorKind},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
};

const MAX_STARTS: usize = 64;

// The reader may already be waiting when the VM finishes. Select the envelope
// limit only when input arrives. Each new start slot opens before its challenge
// is published and can be consumed once.
pub(super) fn read_next(
    reader: &mut impl BufRead,
    restart: &AtomicBool,
    pending: &Mutex<Option<Pending>>,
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
            read_record(reader, START_LIMIT).map(Some)
        }
    } else {
        deliver(pending, read_record(reader, WIRE_LIMIT)?).map(Some)
    }
}

#[derive(Default)]
struct Sequence {
    first_scope: Option<Value>,
    sessions: BTreeSet<String>,
}

impl Sequence {
    fn run(
        &mut self,
        transport: &mut StdioTransport,
        token: &str,
    ) -> Result<Option<(Value, String)>, WorkerFailure> {
        let Some(mut start) = transport.initial()? else {
            return Ok(None);
        };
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
        let report = operations::execute(transport, start, None, None)?;
        if !transport.is_live() {
            return Err("worker connection closed before report delivery".into());
        }
        Ok(Some((scope, encode_report(&report)?)))
    }
}

pub(super) fn serve() -> Result<(), String> {
    let restart = Arc::new(AtomicBool::new(false));
    let mut transport = StdioTransport::open(Some(restart.clone()));
    transport.version = operations::WORKER_VERSION;
    let mut token = challenge()?;
    transport.write(
        json!({"agent_worker_version":transport.version,"kind":"operations_ready",
        "reuse_version":1,"challenge":token}),
        WIRE_LIMIT,
    )?;
    let mut sequence = Sequence::default();
    for _ in 0..MAX_STARTS {
        let (scope, report) = match sequence.run(&mut transport, &token) {
            Ok(Some(pair)) => pair,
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
        transport.write(
            json!({"agent_worker_version":transport.version, "kind":"report",
            "scope":scope,"report_json":report,"next_challenge":token}),
            TERMINAL_LIMIT,
        )?;
    }
    transport.retire();
    Ok(())
}

//! Bounded Rust VM executions driven by an independent host process.
//! stdout is a carrier only; no Tauri runtime, child application or evaluator.
#[cfg(feature = "bench-exchange")]
mod exchange_bench;
mod json_lines;
mod operations;
mod output;
mod reuse;

use crate::{
    ExecutionFailure, ExecutionFailureCode, PreparedTask, RegisteredRunError, Scope, Transport,
    describe_registered,
    failure::SyntaxCapture,
    log_output::LogLines,
    logging::{LogLevel, SessionLog},
    task::{prepare_inputs, run_registered_task},
    worker_profile::{PhaseTimings, ProfiledTransport},
};
use json_lines::{Correlation, challenge, read_record};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    io::{BufReader, Write},
    process::ExitCode,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc::{Receiver, sync_channel},
    },
    thread,
    time::{Duration, Instant},
};

const START_LIMIT: usize = 128 * 1024;
const WIRE_LIMIT: usize = 64 * 1024;
const REPORT_LIMIT: usize = 128 * 1024;
const TERMINAL_LIMIT: usize = 512 * 1024;
const TIMEOUT: Duration = Duration::from_secs(5);

const HELP: &str = "\
Usage: leselang-agent-worker COMMAND

  --help, -h             Show this help.
  --version, -V          Print the worker package version.
  --describe             Print the registered GUI operation catalog as JSON.
  --describe-operations  Print scalar worker profiles, encodings and limits as JSON.
  --serve-operations=v1  Serve sequential lese.operations tasks with fresh admission.
  --serve-operations=v2  Also reuse the last matching compiled program on this endpoint.

  [--profile-gui | --profile-operations=v1] [--log-session ID [--log-level LEVEL]] --serve
                         Serve one task over standard input and output.
                         Log levels: debug, info (default), warn, error.
";

enum WorkerProfile {
    Gui(PhaseTimings),
    Operations(PhaseTimings),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct StartScope {
    window: String,
    epoch: String,
    session: String,
}

impl StartScope {
    fn admit(self) -> Result<Scope, String> {
        if [&self.window, &self.epoch, &self.session]
            .iter()
            .any(|name| !crate::gateway::valid_name(name))
        {
            return Err("invalid worker scope".into());
        }
        Ok(Scope {
            window: self.window,
            epoch: self.epoch,
            session: self.session,
        })
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Start {
    agent_worker_version: u32,
    kind: String,
    scope: StartScope,
    source: String,
    arguments: BTreeMap<String, String>,
}

fn admit_start(
    mut value: Value,
    profile: Option<&PhaseTimings>,
    syntax: Option<&mut SyntaxCapture>,
) -> Result<(Scope, PreparedTask), String> {
    // Version three opts into terminal execution reports without conflating
    // that choice with the independent single/named-input admission rules.
    // Legacy versions retain their exact field set, including rejecting this
    // new field even when its value is null.
    let named_inputs = if value["agent_worker_version"].as_u64() == Some(3) {
        match value
            .as_object_mut()
            .and_then(|fields| fields.remove("input_mode"))
        {
            Some(Value::String(mode)) if mode == "single_string" => false,
            Some(Value::String(mode)) if mode == "named_strings" => true,
            _ => return Err("invalid worker input mode".into()),
        }
    } else {
        value["agent_worker_version"].as_u64() == Some(2)
    };
    let start: Start = serde_json::from_value(value).map_err(|_| "invalid worker start record")?;
    if !matches!(start.agent_worker_version, 1..=3) || start.kind != "start" {
        return Err("unsupported worker start record".into());
    }
    let scope = start.scope.admit()?;
    // Complete syntax, type and argument admission before any Bridge request.
    let arguments = start.arguments.into_iter().collect();
    let _compile_timer = profile.map(PhaseTimings::start_compile);
    let prepared = prepare_inputs(&start.source, arguments, named_inputs, syntax)?;
    Ok((scope, prepared))
}

#[derive(Clone)]
struct Pending {
    version: u32,
    correlation: Correlation,
    challenge: String,
}

fn deliver(pending: &Mutex<Option<Pending>>, mut value: Value) -> Result<Value, String> {
    let fields = value.as_object().ok_or("invalid worker reply envelope")?;
    if fields.len() != 4
        || !matches!(value["agent_worker_version"].as_u64(), Some(1..=4))
        || value["kind"] != "reply"
        || !fields.contains_key("challenge")
        || !fields.contains_key("reply")
    {
        return Err("invalid worker reply envelope".into());
    }
    let mut current = pending
        .lock()
        .map_err(|_| "pending worker request lock failed")?;
    if current.as_ref().is_some_and(|expected| {
        value["agent_worker_version"] == expected.version
            && value["challenge"].as_str() == Some(expected.challenge.as_str())
            && Correlation::read(&value["reply"]) == Some(expected.correlation.borrowed())
    }) {
        current.take();
        Ok(value["reply"].take())
    } else {
        Err("unsolicited, duplicate or foreign worker reply".into())
    }
}

// Field order matches the compact JSON previously emitted from a Value map.
#[derive(Serialize)]
struct RequestFrame<'a> {
    agent_worker_version: u32,
    challenge: &'a str,
    kind: &'static str,
    request: &'a Value,
}

impl<'a> RequestFrame<'a> {
    fn new(version: u32, challenge: &'a str, request: &'a Value) -> Self {
        Self {
            agent_worker_version: version,
            challenge,
            kind: "request",
            request,
        }
    }
}

fn encode_frame(value: &impl Serialize, limit: usize) -> Result<Vec<u8>, String> {
    let mut bytes = serde_json::to_vec(value).map_err(|_| "worker encoding failed")?;
    bytes.push(b'\n');
    if bytes.len() > limit {
        return Err("worker output exceeds wire limit".into());
    }
    Ok(bytes)
}

type Incoming = Result<Option<Value>, String>;

/// A reader and bounded output keep stalled I/O inside the main thread's
/// deadline. Writable local streams can skip the writer thread. Returning
/// from main ends the process even if a background OS call is blocked.
struct StdioTransport {
    version: u32,
    outgoing: output::Output,
    // Only a reusable idle process admits clean EOF between frames.
    incoming: Receiver<Incoming>,
    live: Arc<AtomicBool>,
    pending: Arc<Mutex<Option<Pending>>>,
    #[cfg(feature = "bench-exchange")]
    probe: Option<exchange_bench::Probe>,
}

impl StdioTransport {
    fn open(
        restart: Option<Arc<AtomicBool>>,
        #[cfg(feature = "bench-exchange")] measure: Option<exchange_bench::Mode>,
    ) -> Self {
        let (replies, incoming) = sync_channel(1);
        let replies = Arc::new(replies);
        let live = Arc::new(AtomicBool::new(true));
        let pending = Arc::new(Mutex::new(None));
        #[cfg(feature = "bench-exchange")]
        let probe = measure.map(exchange_bench::Probe::new);
        let outgoing = output::stdout(
            Arc::downgrade(&replies),
            #[cfg(feature = "bench-exchange")]
            probe.as_ref().map(|p| p.clock.clone()),
        );
        let reader_live = live.clone();
        let reader_pending = pending.clone();
        #[cfg(feature = "bench-exchange")]
        let reader_clock = probe.as_ref().map(|p| p.clock.clone());
        thread::spawn(move || {
            let mut reader = BufReader::new(std::io::stdin());
            let mut first = true;
            while reader_live.load(Ordering::Acquire) {
                let record = if first {
                    first = false;
                    reuse::read_start(
                        &mut reader,
                        #[cfg(feature = "bench-exchange")]
                        reader_clock.as_deref(),
                    )
                    .map(Some)
                } else if let Some(restart) = &restart {
                    reuse::read_next(
                        &mut reader,
                        restart,
                        &reader_pending,
                        #[cfg(feature = "bench-exchange")]
                        reader_clock.as_deref(),
                    )
                } else {
                    read_record(&mut reader, WIRE_LIMIT)
                        .and_then(|value| deliver(&reader_pending, value))
                        .map(Some)
                };
                let last = !matches!(record, Ok(Some(_)));
                if record.is_err() {
                    reader_live.store(false, Ordering::Release);
                }
                #[cfg(feature = "bench-exchange")]
                if let Some(clock) = &reader_clock {
                    clock.sending();
                }
                if replies.try_send(record).is_err() {
                    reader_live.store(false, Ordering::Release);
                    break;
                }
                if last {
                    break;
                }
            }
        });
        Self {
            version: 1,
            outgoing,
            incoming,
            live,
            pending,
            #[cfg(feature = "bench-exchange")]
            probe,
        }
    }

    fn write(&self, value: impl Serialize, limit: usize) -> Result<(), String> {
        self.outgoing.write(encode_frame(&value, limit)?, TIMEOUT)
    }

    fn encode_request(&self, value: RequestFrame<'_>) -> Result<Vec<u8>, String> {
        #[cfg(feature = "bench-exchange")]
        let encoding = self.probe.as_ref().map(|_| Instant::now());
        let bytes = encode_frame(&value, WIRE_LIMIT)?;
        #[cfg(feature = "bench-exchange")]
        if let (Some(probe), Some(started)) = (&self.probe, encoding) {
            probe.encoded(started);
        }
        Ok(bytes)
    }

    fn initial(&self) -> Result<Option<Value>, String> {
        let value = self
            .incoming
            .recv_timeout(TIMEOUT)
            .map_err(|_| "worker start deadline exceeded")??;
        if !self.is_live() {
            return Err("worker connection closed before admission".into());
        }
        Ok(value)
    }

    fn retire(&self) {
        self.live.store(false, Ordering::Release);
        if let Ok(mut pending) = self.pending.lock() {
            pending.take();
        }
    }

    fn send_failure(&self, error: &WorkerFailure, profile: Option<&WorkerProfile>) {
        let mut frame = json!({"agent_worker_version":self.version,"kind":"error","error":error_message(&error.message)});
        if let Some(diagnostic) = &error.diagnostic {
            frame["diagnostic"] = diagnostic.clone();
        }
        if let Some(WorkerProfile::Operations(timings)) = profile {
            frame["worker_profile"] = timings.operations_report();
        }
        let _ = self.write(frame, TERMINAL_LIMIT);
    }

    fn serve(
        &mut self,
        profile: Option<&WorkerProfile>,
        log: Option<&SessionLog<'_>>,
    ) -> Result<Value, WorkerFailure> {
        if let Some(profile) = profile {
            let ready = match profile {
                WorkerProfile::Gui(_) => {
                    self.version = 3;
                    json!({"agent_worker_version":3,"kind":"profile_ready"})
                }
                WorkerProfile::Operations(_) => {
                    self.version = operations::WORKER_VERSION;
                    json!({"agent_worker_version":self.version,"kind":"profile_ready","profile_version":1})
                }
            };
            self.write(ready, WIRE_LIMIT)?;
        }
        let initial = self.initial()?.ok_or("missing worker start record")?;
        let version = initial["agent_worker_version"].as_u64();
        let gui_profile = match profile {
            Some(WorkerProfile::Gui(timings)) => {
                if version != Some(3) {
                    return Err("GUI profiling requires worker version three".into());
                }
                Some(timings)
            }
            Some(WorkerProfile::Operations(timings)) => {
                if version != Some(u64::from(operations::WORKER_VERSION)) {
                    return Err("scalar profiling requires worker version four".into());
                }
                let mut measured = ProfiledTransport {
                    inner: self,
                    profile: timings,
                };
                return operations::execute(&mut measured, initial, log, Some(timings));
            }
            None => None,
        };
        if let Some(version @ 1..=4) = version {
            self.version = version as u32;
        }
        if self.version == operations::WORKER_VERSION {
            return operations::execute(self, initial, log, None);
        }
        let (scope, prepared) = admit_start(initial, gui_profile, None)?;
        if !self.is_live() {
            return Err("worker connection closed before execution".into());
        }
        let version = self.version;
        execute_admitted(self, scope, prepared, version, gui_profile, log).map_err(Into::into)
    }
}

impl Transport for StdioTransport {
    fn exchange(&mut self, request: Value) -> Result<Value, String> {
        (&*self).exchange(request)
    }

    fn is_live(&self) -> bool {
        self.live.load(Ordering::Acquire)
    }
}

// A connection owns a fresh scoped view of the same bounded stdio channel.
// Only the worker loop can create it, with at most one outstanding exchange.
impl Transport for &StdioTransport {
    fn exchange(&mut self, request: Value) -> Result<Value, String> {
        let result = (|| {
            let began = Instant::now();
            if !self.is_live() {
                return Err("worker connection is retired".into());
            }
            let challenge = challenge()?;
            let correlation =
                Correlation::read(&request).ok_or("worker request lacks correlation")?;
            {
                let mut pending = self
                    .pending
                    .lock()
                    .map_err(|_| "pending worker request lock failed")?;
                if pending.is_some() {
                    return Err("a worker request is already pending".into());
                }
                *pending = Some(Pending {
                    version: self.version,
                    correlation,
                    challenge: challenge.clone(),
                });
            }
            let bytes =
                self.encode_request(RequestFrame::new(self.version, &challenge, &request))?;
            let reply = self.outgoing.request(bytes, began, TIMEOUT, |remaining| {
                self.incoming
                    .recv_timeout(remaining)
                    .map_err(|_| "worker reply deadline exceeded; outcome may be partial")??
                    .ok_or_else(|| "worker connection closed before reply".into())
            })?;
            #[cfg(feature = "bench-exchange")]
            let received = self.probe.as_ref().map(|_| Instant::now());
            if !self.is_live() {
                return Err("worker connection retired before acceptance".into());
            }
            #[cfg(feature = "bench-exchange")]
            if let (Some(probe), Some(received)) = (&self.probe, received) {
                probe.record(began, received, request["request_id"].as_u64().unwrap())?;
            }
            Ok(reply)
        })();
        if result.is_err() {
            self.retire();
        }
        result
    }

    fn is_live(&self) -> bool {
        self.live.load(Ordering::Acquire)
    }
}

fn execute_admitted(
    transport: &mut impl Transport,
    scope: Scope,
    prepared: PreparedTask,
    version: u32,
    profile: Option<&PhaseTimings>,
    log: Option<&SessionLog<'_>>,
) -> Result<Value, String> {
    let result = match profile {
        Some(profile) => {
            let mut measured = ProfiledTransport {
                inner: transport,
                profile,
            };
            run_registered_task(&mut measured, scope, prepared, Some(profile), log)
        }
        None => run_registered_task(transport, scope, prepared, None, log),
    };
    match result {
        Ok(report) => Ok(report),
        Err(error) if version == 3 && transport.is_live() => Ok(execution_failure_report(error)),
        Err(error) => Err(error.to_string()),
    }
}

fn execution_failure_report(error: ExecutionFailure) -> Value {
    let code = error.code();
    let message = error.to_string();
    let message = if message.is_empty() {
        "workflow execution failed".to_owned()
    } else if message.len() <= 4096 {
        message
    } else {
        let suffix = "… [truncated]";
        let mut end = 4096 - suffix.len();
        while !message.is_char_boundary(end) {
            end -= 1;
        }
        format!("{}{suffix}", &message[..end])
    };
    json!({
        "schema_version": 1,
        "kind": "javascript_task_run",
        "profile": "javascript.registered",
        "status": if code == ExecutionFailureCode::Cancelled { "cancelled" } else { "failed" },
        "error": message,
        "possible_partial_effects": true,
        "execution_failure": { "code": code.as_str() },
    })
}

fn error_message(error: &str) -> String {
    let mut end = error.len().min(1024);
    while !error.is_char_boundary(end) {
        end -= 1;
    }
    error[..end].to_owned()
}

struct WorkerFailure {
    message: String,
    diagnostic: Option<Value>,
}

impl From<String> for WorkerFailure {
    fn from(message: String) -> Self {
        Self {
            message,
            diagnostic: None,
        }
    }
}

impl From<&str> for WorkerFailure {
    fn from(message: &str) -> Self {
        message.to_owned().into()
    }
}

fn encode_report(report: &Value) -> Result<String, String> {
    let raw = serde_json::to_string(report).map_err(|_| "worker report encoding failed")?;
    if raw.len() > REPORT_LIMIT {
        return Err("worker report exceeds 128 KiB".into());
    }
    Ok(raw)
}

/// Compile and run one v3 GUI start record using an in-process registered
/// transport. All requests (including inventory reads) follow the same
/// gateway and VM driver as a stdio run. The caller owns the exchange scope.
pub fn run_registered_v3(
    transport: &mut impl Transport,
    start_json: &[u8],
) -> Result<String, String> {
    run_registered_v3_logged(transport, start_json, None)
}

/// Opt into a source location for syntax rejection on the in-process v3 path.
/// Admitted execution failures retain the same report as [`run_registered_v3`].
pub fn run_registered_v3_detailed(
    transport: &mut impl Transport,
    start_json: &[u8],
    log: Option<&SessionLog<'_>>,
) -> Result<String, RegisteredRunError> {
    let mut syntax = None;
    run_v3(transport, start_json, log, Some(&mut syntax))
        .map_err(|message| RegisteredRunError { message, syntax })
}

/// A subscription covers only this VM. Admission precedes the first event.
pub fn run_registered_v3_logged(
    transport: &mut impl Transport,
    start_json: &[u8],
    log: Option<&SessionLog<'_>>,
) -> Result<String, String> {
    run_v3(transport, start_json, log, None)
}

fn run_v3(
    transport: &mut impl Transport,
    start_json: &[u8],
    log: Option<&SessionLog<'_>>,
    syntax: Option<&mut SyntaxCapture>,
) -> Result<String, String> {
    if start_json.len() >= START_LIMIT || !transport.is_live() {
        return Err("invalid or closed registered run".into());
    }
    let start = json_lines::parse_record(start_json)?;
    if start["agent_worker_version"].as_u64() != Some(3) {
        return Err("unsupported registered start version".into());
    }
    let (scope, prepared) = admit_start(start, None, syntax)?;
    let report = execute_admitted(transport, scope, prepared, 3, None, log)?;
    if !transport.is_live() {
        return Err("transport closed before report delivery".into());
    }
    encode_report(&report)
}

fn serve(profile: Option<WorkerProfile>, log: Option<&SessionLog<'_>>) -> Result<(), String> {
    let mut transport = StdioTransport::open(
        None,
        #[cfg(feature = "bench-exchange")]
        None,
    );
    let mut terminal_started = false;
    let result = transport.serve(profile.as_ref(), log).and_then(|report| {
        let report_json = encode_report(&report)?;
        if !transport.is_live() {
            return Err("worker connection closed before report delivery".into());
        }
        terminal_started = true;
        let mut frame =
            json!({"agent_worker_version":transport.version,"kind":"report","report_json":report_json});
        if let Some(profile) = &profile {
            frame["worker_profile"] = match profile {
                WorkerProfile::Gui(timings) => timings.gui_report(),
                WorkerProfile::Operations(timings) => timings.operations_report(),
            };
        }
        transport.write(frame, TERMINAL_LIMIT)?;
        if !transport.is_live() {
            return Err("worker connection closed during report delivery".into());
        }
        Ok(())
    });
    if let Err(error) = &result {
        transport.retire();
        // Error delivery is best effort and bounded, including an unread stdout.
        // Once report output begins, report failure through the exit status;
        // never follow a partial or complete report with a second terminal.
        if !terminal_started {
            transport.send_failure(error, profile.as_ref());
        }
    }
    transport.retire();
    result.map_err(|error| {
        let message = if log.is_some() {
            "run failed".to_owned()
        } else {
            error_message(&error.message)
        };
        format!("{message}; outcome may be partial; no retry")
    })
}

fn serve_options(mut options: &[&str]) -> Result<(), String> {
    let mut profile = None;
    let mut id = None;
    let mut level = None;
    while !options.is_empty() {
        match options {
            ["--profile-gui", rest @ ..] if profile.is_none() => {
                profile = Some(WorkerProfile::Gui(PhaseTimings::default()));
                options = rest;
            }
            ["--profile-operations=v1", rest @ ..] if profile.is_none() => {
                profile = Some(WorkerProfile::Operations(PhaseTimings::default()));
                options = rest;
            }
            ["--log-session", value, rest @ ..] if id.is_none() => {
                id = Some(*value);
                options = rest;
            }
            ["--log-level", value, rest @ ..] if level.is_none() => {
                level = Some(match *value {
                    "debug" => LogLevel::Debug,
                    "info" => LogLevel::Info,
                    "warn" => LogLevel::Warn,
                    "error" => LogLevel::Error,
                    _ => return Err("unknown log level".into()),
                });
                options = rest;
            }
            _ => return Err("invalid worker options; use --help".into()),
        }
    }
    match (id, level) {
        (None, None) => serve(profile, None),
        (Some(id), minimum) => {
            let lines = LogLines::default();
            let sink = |record: crate::logging::LogRecord<'_>| {
                lines.write(record, &mut std::io::stderr().lock())
            };
            let log = SessionLog::new(id, minimum.unwrap_or(LogLevel::Info), &sink)
                .map_err(|error| error.to_string())?;
            serve(profile, Some(&log))
        }
        _ => Err("--log-level requires --log-session".into()),
    }
}

pub fn main() -> ExitCode {
    let args = std::env::args_os().skip(1).collect::<Vec<_>>();
    let strings: Option<Vec<_>> = args.iter().map(|arg| arg.to_str()).collect();
    let args = strings.as_deref().unwrap_or(&[]);
    let result = match args {
        ["--help" | "-h"] => std::io::stdout()
            .lock()
            .write_all(HELP.as_bytes())
            .map_err(|_| "cannot write worker help".into()),
        ["--version" | "-V"] => writeln!(
            std::io::stdout().lock(),
            "leselang-agent-worker {}",
            env!("CARGO_PKG_VERSION")
        )
        .map_err(|_| "cannot write worker version".into()),
        ["--describe"] => describe_registered().and_then(|catalog| {
            std::io::stdout()
                .write_all(catalog.as_bytes())
                .map_err(|_| "cannot write worker catalog".into())
        }),
        ["--describe-operations"] => {
            writeln!(std::io::stdout().lock(), "{}", operations::capabilities())
                .map_err(|_| "cannot write scalar worker capabilities".into())
        }
        ["--serve-operations=v1"] => reuse::serve(
            reuse::Mode::Fresh,
            #[cfg(feature = "bench-exchange")]
            None,
        ),
        ["--serve-operations=v2"] => reuse::serve(
            reuse::Mode::Compiled,
            #[cfg(feature = "bench-exchange")]
            None,
        ),
        #[cfg(feature = "bench-exchange")]
        ["--bench-exchange", "--serve-operations=v1"] => {
            reuse::serve(reuse::Mode::Fresh, Some(exchange_bench::Mode::Effects))
        }
        #[cfg(feature = "bench-exchange")]
        ["--bench-exchange", "--serve-operations=v2"] => {
            reuse::serve(reuse::Mode::Compiled, Some(exchange_bench::Mode::Effects))
        }
        #[cfg(feature = "bench-exchange")]
        ["--bench-invocation", "--serve-operations=v1"] => {
            reuse::serve(reuse::Mode::Fresh, Some(exchange_bench::Mode::Invocations))
        }
        #[cfg(feature = "bench-exchange")]
        ["--bench-invocation", "--serve-operations=v2"] => reuse::serve(
            reuse::Mode::Compiled,
            Some(exchange_bench::Mode::Invocations),
        ),
        [options @ .., "--serve"] => serve_options(options),
        _ => Err("invalid worker command; use --help".into()),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("Agent worker: {error}");
            ExitCode::FAILURE
        }
    }
}

#[cfg(test)]
mod tests {
    mod frame_benchmark;

    use super::*;
    use crate::run_prepared_registered_task;

    fn admit(value: Value) -> Result<(Scope, PreparedTask), String> {
        admit_start(value, None, None)
    }

    fn start(source: &str, arguments: Value) -> Value {
        json!({"agent_worker_version":1,"kind":"start","scope":{"window":"node","epoch":"instance","session":"run_1"},"source":source,"arguments":arguments})
    }

    #[test]
    fn complete_admission_rejects_bad_source_input_scope_and_fields_before_transport() {
        for value in [
            start("this is not source", json!({})),
            start("fn main(text: string) = text", json!({})),
            start("fn main() = true", json!({"text":"extra"})),
            start("fn main() = true", json!({"x":true})),
            start(
                "fn main(text: string) = text",
                json!({"text":"x".repeat(4097)}),
            ),
            start(&" ".repeat(16 * 1024 + 1), json!({})),
            {
                let mut value = start("fn main() = true", json!({}));
                value["scope"]["window"] = json!("invalid.window");
                value
            },
            {
                let mut value = start("fn main() = true", json!({}));
                value["profile"] = json!("tauri.typescript");
                value
            },
            {
                let mut value = start("fn main() = true", json!({}));
                value["kind"] = json!("reply");
                value
            },
        ] {
            assert!(admit(value).is_err());
        }
    }

    #[test]
    fn named_start_requires_explicit_version_two_and_reply_versions_cannot_cross() {
        let source = "fn main(title: string, content: string) = title";
        let mut value = start(source, json!({"title":"Title", "content":"Content"}));
        assert!(
            admit(value.clone()).is_err(),
            "legacy startup keeps its one-input limit"
        );
        value["agent_worker_version"] = json!(2);
        assert!(admit(value.clone()).is_ok());
        value["arguments"]["content"] = json!(true);
        assert!(admit(value.clone()).is_err());
        // Keep every other field valid so an argument failure cannot mask a
        // regression in version admission.
        for version in [
            json!(0),
            json!(4),
            json!(-1),
            json!("2"),
            json!(null),
            json!(2.0),
        ] {
            let mut value = start("fn main() = true", json!({}));
            value["agent_worker_version"] = version;
            assert!(admit(value).is_err());
        }

        let reply = json!({"transport_version":1,"window":"node","epoch":"instance","session":"run_1","request_id":1});
        let pending = Mutex::new(Some(Pending {
            version: 2,
            correlation: Correlation::read(&reply).unwrap(),
            challenge: "a".repeat(64),
        }));
        let mut envelope = json!({"agent_worker_version":1,"kind":"reply","challenge":"a".repeat(64),"reply":reply});
        assert!(deliver(&pending, envelope.clone()).is_err());
        envelope["agent_worker_version"] = json!(2);
        assert_eq!(deliver(&pending, envelope).unwrap(), reply);
    }

    #[test]
    fn execution_reports_require_version_three_with_an_explicit_bounded_input_mode() {
        let mut single = start(
            "fn main(content: string) = content",
            json!({"content":"Text"}),
        );
        single["agent_worker_version"] = json!(3);
        for invalid in [
            None,
            Some(json!(null)),
            Some(json!(true)),
            Some(json!("other")),
        ] {
            let mut value = single.clone();
            if let Some(mode) = invalid {
                value["input_mode"] = mode;
            }
            assert!(admit(value).is_err());
        }
        single["input_mode"] = json!("single_string");
        assert!(admit(single.clone()).is_ok());
        single["input_mode"] = json!("named_strings");
        assert!(admit(single).is_ok());

        let mut named = start(
            "fn main(title: string, content: string) = title",
            json!({"title":"Title", "content":"Content"}),
        );
        named["agent_worker_version"] = json!(3);
        named["input_mode"] = json!("single_string");
        assert!(admit(named.clone()).is_err());
        named["input_mode"] = json!("named_strings");
        assert!(admit(named.clone()).is_ok());
        named["arguments"]["content"] = json!("文".repeat(1366));
        assert!(admit(named).is_err(), "the UTF-8 input bound is unchanged");

        for version in [1, 2] {
            for mode in [json!(null), json!("single_string"), json!("named_strings")] {
                let mut legacy = start("fn main() = true", json!({}));
                legacy["agent_worker_version"] = json!(version);
                legacy["input_mode"] = mode;
                assert!(admit(legacy).is_err(), "legacy frames remain exact");
            }
        }
        let mut extra = start("fn main() = true", json!({}));
        extra["agent_worker_version"] = json!(3);
        extra["input_mode"] = json!("single_string");
        extra["execution_reports"] = json!("v1");
        assert!(admit(extra).is_err());
    }

    #[test]
    fn reply_gate_pins_all_versions_without_consuming_foreign_replies() {
        let reply = json!({"transport_version":1,"window":"node","epoch":"instance","session":"run_1","request_id":1});
        for version in [1, 2, 3, 4] {
            let pending = Mutex::new(Some(Pending {
                version,
                correlation: Correlation::read(&reply).unwrap(),
                challenge: "a".repeat(64),
            }));
            for foreign in [0, 1, 2, 3, 4, 5] {
                if foreign != version {
                    let envelope = json!({"agent_worker_version":foreign,"kind":"reply","challenge":"a".repeat(64),"reply":reply});
                    assert!(deliver(&pending, envelope).is_err());
                    assert!(pending.lock().unwrap().is_some());
                }
            }
            let envelope = json!({"agent_worker_version":version,"kind":"reply","challenge":"a".repeat(64),"reply":reply});
            assert_eq!(deliver(&pending, envelope.clone()).unwrap(), reply);
            assert!(deliver(&pending, envelope).is_err());
        }
    }

    #[test]
    fn framed_json_rejects_duplicate_truncated_oversized_and_invalid_utf8_data() {
        for bytes in [
            b"{\"x\":1,\"x\":2}\n".as_slice(),
            b"{\"x\":{\"a\":1,\"a\":2}}\n",
            b"{}",
            b"\xff\n",
            b"true false\n",
        ] {
            assert!(read_record(&mut std::io::Cursor::new(bytes), WIRE_LIMIT).is_err());
        }
        assert!(
            read_record(
                &mut std::io::Cursor::new(vec![b' '; START_LIMIT + 1]),
                START_LIMIT
            )
            .is_err()
        );
        assert_eq!(
            read_record(
                &mut std::io::Cursor::new(b"{\"a\":[true,null,1]}\n"),
                WIRE_LIMIT
            )
            .unwrap(),
            json!({"a":[true,null,1]})
        );
    }

    #[test]
    fn request_frames_match_the_original_json_envelope_in_every_version() {
        let challenge = "0123456789abcdef".repeat(4);
        for version in 1..=4 {
            let (operation, arguments) = if version == 4 {
                ("meter.add", json!({"amount":"9007199254740993"}))
            } else {
                (
                    "gui.set_text",
                    json!({"target":{"name":"draft","generation":2},
                    "expected_revision":3,"text":"行\n\"A\"\\🦀\u{0001}"}),
                )
            };
            let request = json!({"window":"main","epoch":"e","session":"s","transport_version":1,
                "request_id":2,"budget_ms":5000,"operation":operation,"arguments":arguments});
            let frame = RequestFrame::new(version, &challenge, &request);
            assert_eq!(
                encode_frame(&frame, WIRE_LIMIT).unwrap(),
                original_request_frame(version, &challenge, &request)
            );
        }
    }

    fn original_request_frame(version: u32, challenge: &str, request: &Value) -> Vec<u8> {
        let envelope = json!({"agent_worker_version":version,"kind":"request",
            "challenge":challenge,"request":request});
        let mut bytes = serde_json::to_vec(&envelope).unwrap();
        bytes.push(b'\n');
        bytes
    }

    #[test]
    fn request_frame_size_includes_the_terminating_lf() {
        let challenge = "a".repeat(64);
        let request = |padding| json!({"text":format!("雪\t{}", "x".repeat(padding))});
        let overhead = original_request_frame(3, &challenge, &request(0)).len();
        for size in [65_536, 65_537] {
            let request = request(size - overhead);
            let original = original_request_frame(3, &challenge, &request);
            assert_eq!(original.len(), size);
            let result = encode_frame(&RequestFrame::new(3, &challenge, &request), WIRE_LIMIT);
            if size == 65_536 {
                assert_eq!(result.unwrap(), original);
            } else {
                assert_eq!(result.unwrap_err(), "worker output exceeds wire limit");
            }
        }
    }

    #[test]
    fn reply_gate_refuses_preplay_foreign_scope_challenge_extra_fields_and_duplicate() {
        let reply = json!({"transport_version":1,"window":"node","epoch":"instance","session":"run_1","request_id":1});
        let value = json!({"agent_worker_version":1,"kind":"reply","challenge":"a".repeat(64),"reply":reply});
        let pending = Mutex::new(None);
        assert!(deliver(&pending, value.clone()).is_err());
        *pending.lock().unwrap() = Some(Pending {
            version: 1,
            correlation: Correlation::read(&reply).unwrap(),
            challenge: "a".repeat(64),
        });
        for field in [
            "window",
            "epoch",
            "session",
            "request_id",
            "transport_version",
        ] {
            let mut foreign = value.clone();
            foreign["reply"][field] = json!("foreign");
            assert!(deliver(&pending, foreign).is_err());
        }
        for (field, invalid) in [
            ("agent_worker_version", json!(2)),
            ("kind", json!("start")),
            ("challenge", json!("b".repeat(64))),
            ("extra", json!(true)),
        ] {
            let mut foreign = value.clone();
            foreign[field] = invalid;
            assert!(deliver(&pending, foreign).is_err());
        }
        assert_eq!(deliver(&pending, value.clone()).unwrap(), reply);
        assert!(deliver(&pending, value).is_err());
    }

    struct EmptyRegistry {
        requests: usize,
        live: bool,
    }
    impl Transport for EmptyRegistry {
        fn exchange(&mut self, request: Value) -> Result<Value, String> {
            self.requests += 1;
            assert_eq!(request["operation"], "gui.list");
            Ok(
                json!({"transport_version":1,"window":request["window"],"epoch":request["epoch"],"session":request["session"],"request_id":request["request_id"],"status":"ok","value":[],"error":null}),
            )
        }
        fn is_live(&self) -> bool {
            self.live
        }
    }

    #[test]
    fn in_process_v3_rejects_invalid_starts_before_any_page_request() {
        let mut transport = EmptyRegistry {
            live: true,
            requests: 0,
        };
        let legacy = start("fn main() = 0", json!({})).to_string();
        let mut value = start("fn main(text: string) = text", json!({"text":"a"}));
        value["agent_worker_version"] = json!(3);
        value["input_mode"] = json!("single_string");
        let valid = value.to_string();
        let duplicate = valid.replace(r#""text":"a""#, r#""text":"a","text":"b""#);
        for bytes in [
            legacy.as_bytes(),
            duplicate.as_bytes(),
            &vec![b' '; START_LIMIT],
        ] {
            assert!(run_registered_v3(&mut transport, bytes).is_err());
        }
        transport.live = false;
        assert!(run_registered_v3(&mut transport, valid.as_bytes()).is_err());
        assert_eq!(transport.requests, 0);
        transport.live = true;
        let report = run_registered_v3(&mut transport, valid.as_bytes()).unwrap();
        let report: Value = serde_json::from_str(&report).unwrap();
        assert_eq!(report["result"], json!({"type":"string","value":"a"}));
        assert_eq!(transport.requests, 1);
    }

    #[test]
    fn admitted_no_input_and_renamed_input_tasks_run_the_real_vm_with_typed_results() {
        for (source, arguments, result) in [
            (
                "fn main() = 18446744073709551615",
                json!({}),
                json!({"type":"integer","value":u64::MAX}),
            ),
            (
                "fn main() = true",
                json!({}),
                json!({"type":"boolean","value":true}),
            ),
            (
                "fn main() = none",
                json!({}),
                json!({"type":"none","value":null}),
            ),
            (
                "fn main(content: string) = content",
                json!({"content":"quote \" \\ 文本\n✓"}),
                json!({"type":"string","value":"quote \" \\ 文本\n✓"}),
            ),
        ] {
            let (scope, prepared) = admit(start(source, arguments)).unwrap();
            let mut transport = EmptyRegistry {
                requests: 0,
                live: true,
            };
            let report = run_prepared_registered_task(&mut transport, scope, prepared).unwrap();
            assert_eq!(report["kind"], "javascript_task_run");
            assert_eq!(report["profile"], "javascript.registered");
            assert_eq!(report["result"], result);
            assert_eq!(report["effects"], 0);
            assert!(report["fuel_remaining"].as_u64().unwrap() < 10_000);
            assert_eq!(report["objects_before"], json!([]));
            assert_eq!(report["objects_after"], json!([]));
            assert_eq!(transport.requests, 1);
        }
    }

    #[test]
    fn closed_transport_never_starts_a_registered_task() {
        for version in [1, 2, 3] {
            let (scope, prepared) = admit(start("fn main() = true", json!({}))).unwrap();
            let mut transport = EmptyRegistry {
                requests: 0,
                live: false,
            };
            assert!(
                execute_admitted(&mut transport, scope, prepared, version, None, None).is_err()
            );
            assert_eq!(transport.requests, 0);
        }
    }

    #[test]
    fn live_missing_object_failure_is_a_terminal_report_only_with_explicit_version_three() {
        let source = "fn main() = bind(target: gui.find(name: \"missing\"), body: true)";
        for version in [1, 2, 3] {
            let (scope, prepared) = admit(start(source, json!({}))).unwrap();
            let mut transport = EmptyRegistry {
                requests: 0,
                live: true,
            };
            let result = execute_admitted(&mut transport, scope, prepared, version, None, None);
            if version == 3 {
                assert_eq!(
                    result.unwrap(),
                    json!({
                        "schema_version":1, "kind":"javascript_task_run", "profile":"javascript.registered",
                        "status":"failed", "error":"unknown registered object", "possible_partial_effects":true,
                        "execution_failure":{"code":"execution_object_unavailable"},
                    })
                );
            } else {
                assert_eq!(result.unwrap_err(), "unknown registered object");
            }
            assert_eq!(
                transport.requests, 1,
                "only the registry bootstrap was sent"
            );
        }
    }

    #[test]
    fn version_three_success_preserves_exact_report_effect_and_fuel_accounting() {
        let source = "fn main() = bind(first: gui.list(), body: gui.list())";
        let mut expected = None;
        for version in [1, 2, 3] {
            let (scope, prepared) = admit(start(source, json!({}))).unwrap();
            let mut transport = EmptyRegistry {
                requests: 0,
                live: true,
            };
            let report =
                execute_admitted(&mut transport, scope, prepared, version, None, None).unwrap();
            assert_eq!(report["effects"], 2);
            assert!(report.get("status").is_none());
            assert!(report.get("execution_failure").is_none());
            if let Some(old) = &expected {
                assert_eq!(&report, old);
            }
            expected = Some(report);
        }
    }

    #[test]
    fn transport_retirement_never_becomes_a_report_and_live_error_text_cannot_select_a_code() {
        struct BrokenRegistry {
            live: bool,
            retire: bool,
        }
        impl Transport for BrokenRegistry {
            fn exchange(&mut self, _: Value) -> Result<Value, String> {
                if self.retire {
                    self.live = false;
                }
                Err("unknown registered object".into())
            }
            fn is_live(&self) -> bool {
                self.live
            }
        }
        for retire in [false, true] {
            let (scope, prepared) = admit(start("fn main() = true", json!({}))).unwrap();
            let mut transport = BrokenRegistry { live: true, retire };
            let result = execute_admitted(&mut transport, scope, prepared, 3, None, None);
            if retire {
                assert_eq!(result.unwrap_err(), "unknown registered object");
            } else {
                let report = result.unwrap();
                assert_eq!(report["error"], "unknown registered object");
                assert_eq!(report["execution_failure"]["code"], "execution_failed");
            }
        }
    }

    #[test]
    fn report_error_text_is_bounded_without_interpreting_it_as_a_failure_code() {
        for message in [
            String::new(),
            "x".repeat(4096),
            "x".repeat(4097),
            "文".repeat(1366),
        ] {
            let report = execution_failure_report(ExecutionFailure::from(message.clone()));
            assert_eq!(report["execution_failure"]["code"], "execution_failed");
            let text = report["error"].as_str().unwrap();
            assert!(!text.is_empty());
            assert!(text.len() <= 4096);
            if message.is_empty() {
                assert_eq!(text, "workflow execution failed");
            } else if message.len() <= 4096 {
                assert_eq!(text, message);
            } else {
                assert!(text.ends_with("… [truncated]"));
            }
        }
        let report = execution_failure_report(ExecutionFailure::from("unknown registered object"));
        assert_eq!(report["execution_failure"]["code"], "execution_failed");
        let report = execution_failure_report(ExecutionFailure::from(crate::Error::Fuel));
        assert_eq!(
            report["execution_failure"]["code"],
            "execution_fuel_exhausted"
        );
    }
}

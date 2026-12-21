//! Private pipe shared by the native selection and job Consumers. Each call
//! runs fixed programs producing at most 10 and 12 VM records respectively.
use leselang_vm::logging::{LogLevel, LogRecord, SessionLog};
use serde_json::{Value, json};
use std::cell::RefCell;

fn subscribe<'a>(config: &'a Value, sink: &'a dyn Fn(LogRecord<'_>)) -> Option<SessionLog<'a>> {
    let level = match config["minLevel"].as_str()? {
        "debug" => LogLevel::Debug,
        "info" => LogLevel::Info,
        "warn" => LogLevel::Warn,
        "error" => LogLevel::Error,
        _ => return None,
    };
    SessionLog::new(config["sessionId"].as_str()?, level, sink).ok()
}

pub(super) fn reply(
    id: u64,
    config: Option<Value>,
    run: impl FnOnce(Option<SessionLog<'_>>) -> super::Result<Value>,
) -> super::Result<Value> {
    let lines = RefCell::new(Vec::new());
    let sink = |row: LogRecord| lines.borrow_mut().push(row.to_string());
    let trace = config.as_ref().and_then(|value| subscribe(value, &sink));
    let outcome = run(trace)?;
    let mut reply = json!({"type":"result","id":id,"outcome":outcome});
    if config.is_some() {
        reply["lines"] = json!(lines.into_inner());
    }
    Ok(reply)
}

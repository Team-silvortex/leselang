//! The private launcher owns stdin/stdout. Only declared tasks are discoverable.
mod authority;
mod contract;
mod pipe;
mod programs;
mod store;
#[cfg(test)]
mod tests;

use authority::Authority;
use leselang_vm::logging::{LogLevel, LogRecord, SessionLog};
use pipe::{Command, Pipe};
use programs::Programs;
use serde_json::{Value, json};
use std::{cell::RefCell, error::Error, io, path::Path};
use store::Store;

type Result<T> = std::result::Result<T, Box<dyn Error>>;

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

fn serve(mut app: Authority, programs: Programs, mut pipe: Pipe) -> Result<()> {
    pipe.emit(&app.ready())?;
    while let Some(command) = pipe.next()? {
        let response = match command {
            Command::Call {
                id,
                request,
                caller,
                log,
            } => {
                // The two fixed one-Effect programs emit at most twelve metadata records.
                let lines = RefCell::new(Vec::new());
                let sink = |row: LogRecord| lines.borrow_mut().push(row.to_string());
                let trace = log.as_ref().and_then(|config| subscribe(config, &sink));
                let outcome = match app.call(id, *request, caller, &programs, &mut pipe, trace) {
                    Ok(value) => value,
                    Err(error) if error.is::<io::Error>() => return Err(error),
                    Err(_) => {
                        json!({"status":"failed","error":"unconfirmed","possiblePartialEffects":true})
                    }
                };
                let mut reply = json!({"type":"result","id":id,"outcome":outcome});
                if log.is_some() {
                    reply["lines"] = json!(lines.into_inner());
                }
                reply
            }
            // A stop can cross a completed result on its way back to the owner.
            Command::Cancel { .. } => continue,
            other => app.control(other)?,
        };
        pipe.emit(&response)?;
    }
    Ok(())
}

fn main() -> Result<()> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    let [role, pause, slots, options @ ..] = args.as_slice() else {
        return Err("invalid startup".into());
    };
    let slots: usize = slots.parse()?;
    if role != "jobs" || !(1..=64).contains(&slots) {
        return Err("invalid startup".into());
    }
    let mut pipe = Pipe {
        input: &mut io::stdin().lock(),
        output: &mut io::stdout().lock(),
        pause,
        line: Vec::new(),
    };
    let opened = match options {
        [mode] if mode == "memory" => Store::memory(slots),
        [mode, path] if mode == "create" && Path::new(path).is_absolute() => {
            Store::create(Path::new(path), slots)
        }
        [mode, path] if mode == "recover" && Path::new(path).is_absolute() => {
            Store::recover(Path::new(path))
        }
        _ => return Err("invalid startup".into()),
    };
    let store = match opened {
        Ok(store) => store,
        Err(reason) => return pipe.emit(&json!({"type":"error","reason":reason})),
    };
    let programs = Programs::compile(&store)?;
    serve(Authority::new(&store), programs, pipe)
}

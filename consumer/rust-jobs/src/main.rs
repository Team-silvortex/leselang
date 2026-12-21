//! The private launcher owns stdin/stdout. Only declared tasks are discoverable.
mod authority;
mod contract;
#[path = "../../support/directory_log.rs"]
mod directory_log;
mod pipe;
mod programs;
mod store;
#[cfg(test)]
mod tests;

use authority::Authority;
use pipe::{Command, Pipe};
use programs::Programs;
use serde_json::json;
use std::{error::Error, io, path::Path};
use store::Store;

type Result<T> = std::result::Result<T, Box<dyn Error>>;

fn serve(mut app: Authority, programs: Programs, mut pipe: Pipe) -> Result<()> {
    pipe.emit(&app.ready())?;
    while let Some(command) = pipe.next()? {
        let response = match command {
            Command::Call {
                id,
                request,
                caller,
                log,
            } => directory_log::reply(id, log, |trace| {
                match app.call(id, *request, caller, &programs, &mut pipe, trace) {
                    Ok(value) => Ok(value),
                    Err(error) if error.is::<io::Error>() => Err(error),
                    Err(_) => Ok(
                        json!({"status":"failed","error":"unconfirmed","possiblePartialEffects":true}),
                    ),
                }
            })?,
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

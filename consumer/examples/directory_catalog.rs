//! A native selection owner. Only the read task is published. The launcher
//! owns the private pipe, admission and independent application snapshots.
#[path = "../support/directory_log.rs"]
mod directory_log;

use leselang_interface::{
    TaskHost,
    embedding::{Fuel, Poll, ScalarValue},
    lese_host,
    logging::SessionLog,
    schema::handoff::ObjectReference,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    cell::{Cell, RefCell},
    error::Error,
    io::{self, BufRead, Read, Write},
};

type Result<T> = std::result::Result<T, Box<dyn Error>>;
const MAX_FRAME: u64 = 32 * 1024;

struct Catalog {
    selected: String,
    title: String,
    revision: u64,
    title_reads: Cell<u64>,
}

#[lese_host(catalog)]
#[lese_task(inspect, "Read the current selection and its title.", current, title)]
impl Catalog {
    #[lese(read, "catalog.read")]
    pub fn current(&self) -> String {
        self.selected.clone()
    }

    #[lese(read, "catalog.read")]
    pub fn title(&self, selected: String) -> String {
        if selected == self.selected {
            // Count at the host boundary even if delivery loses the race.
            self.title_reads.set(self.title_reads.get() + 1);
            self.title.clone()
        } else {
            String::new()
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    reference: ObjectReference,
    task: String,
    arguments: serde_json::Map<String, Value>,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
enum Command {
    Snapshot {
        id: u64,
    },
    Select {
        id: u64,
        request: String,
    },
    Call {
        id: u64,
        request: Request,
        #[serde(rename = "caller")]
        _caller: Option<String>,
        log: Option<Value>,
    },
    Cancel {
        id: u64,
    },
}

fn inspect(
    host: &TaskHost<'_>,
    app: &RefCell<Catalog>,
    request: Request,
    log: Option<SessionLog<'_>>,
) -> Result<Value> {
    let target = request.reference;
    if target.host != "catalog"
        || target.object != "selection"
        || target.revision != app.borrow().revision.to_string()
        || request.task != "inspect"
        || !request.arguments.is_empty()
    {
        return Err("stale or unknown selection".into());
    }
    let grants = &["catalog.read"];
    let fuel = Fuel::new(10_000);
    let mut session = match log {
        Some(log) => host.start_logged(&request.task, &[], grants, fuel, log)?,
        None => host.start(&request.task, &[], grants, fuel)?,
    };
    let mut effects = 0;
    let title = loop {
        match session.poll()? {
            Poll::Request(request) => {
                let permission = session.authorize(request)?;
                let reply = session.dispatch(permission)?;
                session.accept(reply)?;
                effects += 1;
            }
            Poll::Value(ScalarValue::String(value)) => break value,
            _ => return Err("selection unavailable".into()),
        }
    };
    if effects != 2 || title != app.borrow().title {
        return Err("unverified selection".into());
    }
    Ok(json!({"status":"verified", "possiblePartialEffects":false,
        "result":{"type":"string","value":title}, "effects":effects}))
}

fn main() -> Result<()> {
    let app = RefCell::new(Catalog {
        selected: "A".into(),
        title: "document-7".into(),
        revision: 0,
        title_reads: Cell::new(0),
    });
    let host = TaskHost::bind(&app)?;
    let tasks: Vec<_> = host.discover().tasks.iter().map(|task| {
        json!({"id":task.id,"inputs":task.parameters.keys().collect::<Vec<_>>(),"effect":task.effect})
    }).collect();
    let mut input = io::stdin().lock();
    let mut out = io::stdout().lock();
    let mut emit = |message: Value| -> Result<()> {
        serde_json::to_writer(&mut out, &message)?;
        out.write_all(b"\n")?;
        Ok(out.flush()?)
    };
    emit(
        json!({"type":"ready","executor":"rust","manifest":{"host":"catalog",
        "objects":[{"object":"selection","tasks":tasks}]}}),
    )?;
    let mut line = Vec::new();
    loop {
        line.clear();
        if input
            .by_ref()
            .take(MAX_FRAME + 1)
            .read_until(b'\n', &mut line)?
            == 0
        {
            return Ok(());
        }
        if line.len() as u64 > MAX_FRAME || line.last() != Some(&b'\n') {
            return Err("incomplete or oversized catalog frame".into());
        }
        let id = match serde_json::from_slice(&line)? {
            Command::Snapshot { id } => id,
            Command::Select { id, request } if matches!(request.as_str(), "A" | "B") => {
                let mut current = app.borrow_mut();
                current.selected = request;
                current.revision = current
                    .revision
                    .checked_add(1)
                    .ok_or("revision exhausted")?;
                id
            }
            Command::Call {
                id, request, log, ..
            } => {
                emit(directory_log::reply(id, log, |trace| {
                    inspect(&host, &app, request, trace)
                })?)?;
                continue;
            }
            // A read runs to completion. The owner withholds any retired reply.
            Command::Cancel { id } if id > 0 => continue,
            _ => return Err("invalid catalog message".into()),
        };
        let current = app.borrow();
        emit(
            json!({"type":"snapshot","id":id,"state":{"reads":current.title_reads.get(),
            "title":current.title,"selected":current.selected,"revision":current.revision.to_string()}}),
        )?;
    }
}

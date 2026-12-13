//! A private, sequential queue owned by the trusted launcher.
//! Pairing, manual calls, inspection and revocation are launcher controls.
//! Only the generated call_ticket task is advertised to a workflow.
#[cfg(test)]
mod tests;
use leselang_interface::{
    TaskHost,
    embedding::{Fuel, Poll, ScalarValue},
    lese_host,
    schema::handoff::{Handoff, ObjectReference},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    cell::RefCell,
    collections::BTreeSet,
    error::Error,
    io::{self, BufRead, Read, Write},
};

const MAX_ATTEMPTS: usize = 4096;
const MAX_FRAME: u64 = 32 * 1024;

struct Queue {
    calls: u64,
    ticket: String,
}

#[lese_host(queue)]
#[lese_task(call_ticket, "Call a ticket and read the display.", advance, display)]
impl Queue {
    fn new() -> Self {
        Self {
            calls: 0,
            ticket: "A000".to_owned(),
        }
    }

    #[lese(write, "queue.write")]
    pub fn advance(&mut self) -> u64 {
        self.calls += 1;
        self.ticket = format!("A{:03}", self.calls);
        self.calls
    }

    #[lese(read, "queue.read")]
    pub fn display(&self, number: u64) -> String {
        if number == self.calls {
            self.ticket.clone()
        } else {
            String::new()
        }
    }
}

fn execute(queue: &RefCell<Queue>, host: &TaskHost<'_>) -> Result<(String, usize), Box<dyn Error>> {
    let before = queue.borrow().calls;
    let grants = ["queue.write", "queue.read"];
    let mut session = host.start("call_ticket", &[], &grants, Fuel::new(10_000))?;
    let mut effects = 0;
    let observed = loop {
        match session.poll()? {
            Poll::Request(request) => {
                let permission = session.authorize(request)?;
                let reply = session.dispatch(permission)?;
                session.accept(reply)?;
                effects += 1;
            }
            Poll::Value(ScalarValue::String(value)) => break value,
            _ => return Err("missing screen value".into()),
        }
    };
    let live = queue.borrow();
    if effects != 2
        || before.checked_add(1) != Some(live.calls)
        || live.ticket != observed
        || observed != format!("A{:03}", live.calls)
    {
        return Err("display did not confirm the new ticket".into());
    }
    Ok((observed, effects))
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
enum Command {
    Pair {
        instance: String,
        visit: String,
        target: ObjectReference,
    },
    CallTicket {
        id: String,
        target: ObjectReference,
    },
    Claim {
        id: String,
    },
    Discard {
        id: String,
    },
    Inspect {},
    Advance {},
    Revoke {},
}

struct Pair {
    source: ObjectReference,
    target: ObjectReference,
    revoked: bool,
    used: BTreeSet<String>,
    pending: Option<Handoff>,
}

impl Pair {
    fn open(
        instance: String,
        visit: String,
        target: ObjectReference,
    ) -> Result<Self, &'static str> {
        if target.host != "draft" || target.object != "title" {
            return Err("handoff_route");
        }
        let source = ObjectReference {
            host: "queue".into(),
            instance,
            object: "display".into(),
            visit,
            revision: "0".into(),
        };
        source.validate().map_err(|_| "invalid_handoff")?;
        Ok(Self {
            source,
            target,
            revoked: false,
            used: BTreeSet::new(),
            pending: None,
        })
    }

    fn command(
        &mut self,
        cmd: Command,
        queue: &RefCell<Queue>,
        host: &TaskHost<'_>,
    ) -> Result<Value, &'static str> {
        match cmd {
            Command::Inspect {} => {
                let live = queue.borrow();
                Ok(json!({"ok":true, "calls":live.calls, "ticket":live.ticket}))
            }
            Command::Revoke {} => {
                self.revoked = true;
                self.pending = None;
                Ok(json!({"ok":true}))
            }
            _ if self.revoked => Err("handoff_denied"),
            Command::Pair { .. } => Err("handoff_route"),
            Command::Advance {} => {
                queue.borrow_mut().advance();
                Ok(json!({"ok":true}))
            }
            Command::CallTicket { id, target } => {
                // Only the destination's edit revision can change within this pairing.
                if target.host != self.target.host
                    || target.instance != self.target.instance
                    || target.object != self.target.object
                    || target.visit != self.target.visit
                {
                    return Err("handoff_route");
                }
                let mut handoff = Handoff {
                    schema_version: 1,
                    profile: "lese.handoff".into(),
                    id,
                    source: self.source.clone(),
                    target,
                    source_task: "call_ticket".into(),
                    target_task: "save_draft".into(),
                    input: "title".into(),
                    value: String::new(),
                };
                handoff.validate().map_err(|_| "invalid_handoff")?;
                // Never evict a spent ID and accidentally admit its replay.
                if self.used.len() >= MAX_ATTEMPTS || !self.used.insert(handoff.id.clone()) {
                    return Err("handoff_spent");
                }
                self.pending = None;
                let (value, effects) = execute(queue, host).map_err(|_| "handoff_unconfirmed")?;
                handoff.source.revision = queue.borrow().calls.to_string();
                handoff.value = value;
                handoff.validate().map_err(|_| "invalid_handoff")?;
                self.pending = Some(handoff);
                Ok(json!({"ok":true, "handoff":self.pending, "effects":effects}))
            }
            Command::Claim { id } => {
                let handoff = self
                    .pending
                    .take_if(|h| h.id == id)
                    .ok_or("handoff_spent")?;
                let live = queue.borrow();
                if handoff.source.revision != live.calls.to_string() || handoff.value != live.ticket
                {
                    return Err("handoff_stale");
                }
                Ok(json!({"ok":true,"handoff":handoff}))
            }
            Command::Discard { id } => {
                self.pending.take_if(|h| h.id == id);
                Ok(json!({"ok":true}))
            }
        }
    }
}

fn serve(
    mut input: impl BufRead,
    mut output: impl Write,
    mut allowed: bool,
) -> Result<(), Box<dyn Error>> {
    let queue = RefCell::new(Queue::new());
    let host = TaskHost::bind(&queue)?;
    let mut pair: Option<Pair> = None;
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
        if line.last() != Some(&b'\n') {
            return Err("incomplete or oversized queue frame".into());
        }
        let request = serde_json::from_slice(&line).map_err(|_| "invalid_handoff");
        let response = request
            .and_then(|cmd| {
                if let Some(bound) = &mut pair {
                    return bound.command(cmd, &queue, &host);
                }
                match cmd {
                    Command::Pair {
                        instance,
                        visit,
                        target,
                    } if allowed => {
                        pair = Some(Pair::open(instance, visit, target)?);
                        Ok(json!({"ok":true,"catalog":host.discover()}))
                    }
                    _ => Err("handoff_denied"),
                }
            })
            .unwrap_or_else(|error| json!({"ok":false, "error":error}));
        // The launcher's first request is its only opportunity to pair.
        allowed = false;
        serde_json::to_writer(&mut output, &response)?;
        output.write_all(b"\n")?;
        output.flush()?;
    }
}

fn main() -> Result<(), Box<dyn Error>> {
    let allowed = std::env::args_os().skip(1).eq(["--allow-queue"]);
    serve(io::stdin().lock(), io::stdout().lock(), allowed)
}

//! Local test endpoint. The harness owns setup, inspection and grant changes.
//! The offline agent receives just discovery and task invocation.
#[path = "../mapped_inventory/stock.rs"]
mod stock;
#[cfg(test)]
mod tests;

use leselang_interface::{
    TaskError, TaskHost,
    embedding::{
        EffectSessionEnd, EffectSessionStatus, Error as VmError, Fuel, Poll, ScalarValue, Session,
    },
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    cell::RefCell,
    error::Error,
    io::{self, BufRead, Read, Write},
};
use stock::Stock;

type Result<T> = std::result::Result<T, Box<dyn Error>>;

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
enum Command {
    Setup { grants: Vec<String>, fault: Event },
    Discover,
    Invoke { task: String, arguments: Value },
    Inspect,
    Reauthorize,
}

#[derive(Clone, Copy, Deserialize, Serialize, Eq, PartialEq)]
#[serde(rename_all = "snake_case")]
enum Event {
    None,
    RevokeBeforeCommit,
    CancelBeforeCommit,
    RevokeAfterCommit,
    CancelAfterCommit,
    LostReply,
    WrongBalance,
    RevokeDuringVerify,
    CancelDuringVerify,
    #[serde(skip_deserializing)]
    LateReplyRejected,
}

struct Harness {
    grants: Vec<String>,
    attempts: Vec<String>,
    events: Vec<Event>,
    fault: Event,
}

struct Completion {
    balance: u64,
    ticket: Option<u64>,
    accepted: usize,
}

fn cancelled(session: &Session<'_, '_, '_>) -> bool {
    session.status() == EffectSessionStatus::Terminal(EffectSessionEnd::Cancelled)
}

fn interrupted(cancelled: bool) -> Value {
    if cancelled {
        json!({"status":"cancelled","possiblePartialEffects":true,"error":"agent_task_cancelled"})
    } else {
        json!({"status":"failed","possiblePartialEffects":true,"error":"task_execution_failed"})
    }
}

impl Harness {
    fn trigger(&mut self, at: Event) -> bool {
        if self.fault != at {
            return false;
        }
        self.events.push(at);
        self.fault = Event::None;
        true
    }

    fn interrupt(&mut self, session: &mut Session<'_, '_, '_>, revoke: Event, cancel: Event) {
        if self.trigger(revoke) {
            self.revoke_write();
            session.set_grants(&self.grants.iter().map(String::as_str).collect::<Vec<_>>());
        } else if self.trigger(cancel) {
            assert!(session.cancel());
        }
    }

    fn revoke_write(&mut self) {
        self.grants.retain(|cap| cap != "stock.write");
    }

    fn inspect(&self, stock: &Stock) -> Value {
        let (available, rows) = stock.snapshot();
        let reservations: Vec<_> = rows
            .iter()
            .map(|(id, item)| (id.to_string(), item))
            .collect();
        json!({"attempts":self.attempts, "events":self.events, "grants":self.grants, "available":available.to_string(),
               "reservations":reservations})
    }

    // A discarded or refused reply stops this session. Keep the application's
    // ledger alive for a new, separately authorized read.
    fn execute(
        &mut self,
        session: &mut Session<'_, '_, '_>,
        stock: &RefCell<Stock>,
        steps: &[String],
        before: u64,
    ) -> Result<Option<Completion>> {
        let mut ticket = None;
        let mut accepted = 0;
        let balance = loop {
            match session.poll()? {
                Poll::Request(request) => {
                    let name = request.operation().to_owned();
                    if steps.get(accepted) != Some(&name) {
                        return Err("unexpected operation".into());
                    }
                    let permission = session.authorize(request)?;
                    let reserve = name == "stock.reserve";
                    if name == "stock.remaining" && self.trigger(Event::WrongBalance) {
                        stock.borrow_mut().displayed_balance = Some(before);
                    }
                    self.attempts.push(name);
                    if reserve {
                        self.interrupt(
                            session,
                            Event::RevokeBeforeCommit,
                            Event::CancelBeforeCommit,
                        );
                    }
                    let dispatched = session.dispatch(permission);
                    stock.borrow_mut().displayed_balance = None;
                    let reply = match dispatched {
                        Ok(reply) => reply,
                        Err(error) => match error.error {
                            VmError::Denied => return Ok(None),
                            VmError::InvalidState if cancelled(session) => return Ok(None),
                            _ => return Err(error.into()),
                        },
                    };
                    if reserve {
                        if self.trigger(Event::LostReply) {
                            // Close this execution before the receipt can reach the VM.
                            drop(reply);
                            return Ok(None);
                        }
                        self.interrupt(session, Event::RevokeAfterCommit, Event::CancelAfterCommit);
                        let ScalarValue::Integer(id) = reply.value() else {
                            return Err("missing ticket".into());
                        };
                        ticket = Some(*id);
                    }
                    if let Err(rejected) = session.accept(reply) {
                        if !reserve
                            || (!cancelled(session)
                                && self.grants.iter().any(|cap| cap == "stock.write"))
                        {
                            return Err(rejected.into());
                        }
                        self.events.push(Event::LateReplyRejected);
                        return Ok(None);
                    }
                    accepted += 1;
                }
                Poll::Value(ScalarValue::Integer(value)) => break value,
                _ => return Err("incomplete stock invocation".into()),
            }
        };
        Ok(Some(Completion {
            balance,
            ticket,
            accepted,
        }))
    }

    fn invoke(
        &mut self,
        host: &TaskHost<'_>,
        stock: &RefCell<Stock>,
        id: &str,
        arguments: &Value,
    ) -> Result<Value> {
        let invalid =
            || json!({"status":"rejected","possiblePartialEffects":false,"error":"invalid_task"});
        let Some(args) = arguments.as_object().and_then(|fields| {
            fields
                .iter()
                .map(|(key, value)| value.as_str().map(|s| (key.as_str(), s)))
                .collect::<Option<Vec<_>>>()
        }) else {
            return Ok(invalid());
        };
        let grants: Vec<_> = self.grants.iter().map(String::as_str).collect();
        let mut session = match host.start(id, &args, &grants, Fuel::new(10_000)) {
            Ok(session) => session,
            Err(TaskError::InvalidArguments(_) | TaskError::UnknownTask) => return Ok(invalid()),
            Err(TaskError::Denied) => {
                return Ok(
                    json!({"status":"failed","possiblePartialEffects":false,"error":"task_execution_failed"}),
                );
            }
            Err(error) => return Err(error.into()),
        };
        let task = host
            .discover()
            .tasks
            .iter()
            .find(|t| t.id == id)
            .ok_or("unknown task")?;
        let (before, initial_rows) = {
            let ledger = stock.borrow();
            let (balance, rows) = ledger.snapshot();
            (balance, rows.clone())
        };
        let Some(Completion {
            balance,
            ticket,
            accepted,
        }) = self.execute(&mut session, stock, &task.steps, before)?
        else {
            return Ok(interrupted(cancelled(&session)));
        };
        let ledger = stock.borrow();
        let (available, rows) = ledger.snapshot();
        // The VM is complete. Revocation and cancellation now belong to the caller's
        // delivery scope, and must still prevent publishing a valid result.
        if self.trigger(Event::RevokeDuringVerify) {
            self.revoke_write();
        }
        let delivery_cancelled = self.trigger(Event::CancelDuringVerify);
        let verified = accepted == task.steps.len()
            && available == balance
            && match id {
                "read_stock" => before == available && rows == &initial_rows && ticket.is_none(),
                "reserve_stock" => {
                    before.checked_sub(1) == Some(available)
                        && rows.len() == initial_rows.len() + 1
                        && initial_rows
                            .iter()
                            .all(|(id, item)| rows.get(id) == Some(item))
                        && ticket.is_some_and(|id| !initial_rows.contains_key(&id))
                        && ticket.and_then(|id| rows.get(&id)).map(String::as_str)
                            == arguments["item"].as_str()
                }
                _ => false,
            };
        if delivery_cancelled {
            return Ok(interrupted(true));
        }
        if !verified {
            return Ok(
                json!({"status":"failed","possiblePartialEffects":true,"error":"application_verification_failed"}),
            );
        }
        if !task
            .capabilities
            .iter()
            .all(|cap| self.grants.contains(cap))
        {
            return Ok(
                json!({"status":"failed","possiblePartialEffects":true,"error":"task_delivery_withheld"}),
            );
        }
        Ok(json!({"status":"verified","possiblePartialEffects":false,
            "result":{"type":"integer","value":balance.to_string()},
            "effects":accepted,"fuel_remaining":session.fuel_remaining()}))
    }
}

fn serve(mut input: impl BufRead, mut output: impl Write) -> Result<()> {
    let stock = RefCell::new(Stock::new());
    let host = TaskHost::bind(&stock)?;
    let mut harness: Option<Harness> = None;
    let mut line = Vec::new();
    loop {
        line.clear();
        if input.by_ref().take(65536).read_until(b'\n', &mut line)? == 0 {
            return Ok(());
        }
        if line.last() != Some(&b'\n') {
            return Err("incomplete or oversized test frame".into());
        }
        let reply = match (harness.as_mut(), serde_json::from_slice(&line)?) {
            (None, Command::Setup { grants, fault }) => {
                harness = Some(Harness {
                    grants,
                    fault,
                    attempts: vec![],
                    events: vec![],
                });
                json!({"ready":true})
            }
            (Some(app), Command::Reauthorize) => {
                app.grants = vec!["stock.read".to_owned()];
                app.fault = Event::None;
                json!({"ready":true})
            }
            (Some(_), Command::Discover) => serde_json::to_value(host.discover())?,
            (Some(app), Command::Inspect) => app.inspect(&stock.borrow()),
            (Some(app), Command::Invoke { task, arguments }) => {
                app.invoke(&host, &stock, &task, &arguments)?
            }
            _ => return Err("missing, invalid or duplicate setup".into()),
        };
        serde_json::to_writer(&mut output, &reply)?;
        output.write_all(b"\n")?;
        output.flush()?;
    }
}

fn main() -> Result<()> {
    serve(io::stdin().lock(), io::stdout().lock())
}

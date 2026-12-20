//! The owner pairs this process over private stdio. Never send a grant, a
//! document, or a receipt in an approval request or a test barrier.
use crate::{
    Result,
    authority::Authority,
    contract::{self, Reservation, Restore},
};
use leselang_interface_schema::handoff::ObjectReference;
use serde::Deserialize;
use serde_json::{Value, json};
use std::io::{self, BufRead, Read, Write};

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum Command {
    Cancel {
        id: u64,
    },
    Resume {},
    Approval {
        id: u64,
        operation: String,
        allowed: bool,
    },
    Bind {
        id: u64,
        #[serde(deserialize_with = "contract::object")]
        request: Box<Reservation>,
    },
    Restore {
        id: u64,
        #[serde(deserialize_with = "contract::object")]
        request: Box<Restore>,
    },
    Finish {
        id: u64,
        #[serde(deserialize_with = "contract::object")]
        request: Box<Finish>,
    },
    Snapshot {
        id: u64,
    },
    Call {
        id: u64,
        #[serde(deserialize_with = "contract::object")]
        request: Box<Call>,
        caller: Option<String>,
        log: Option<Value>,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Finish {
    pub reference: ObjectReference,
    pub status: String,
    pub result: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Call {
    pub reference: ObjectReference,
    pub task: String,
    #[serde(deserialize_with = "contract::object")]
    pub arguments: Inputs,
}

#[derive(Deserialize)]
#[serde(untagged, deny_unknown_fields)]
pub enum Inputs {
    Recover {},
    Submit { value: String },
}

const FRAME: u64 = 32 * 1024;

pub enum Boundary<'a> {
    Authorize(&'a str),
    Hold(&'a str),
}

pub struct Pipe<'a> {
    pub input: &'a mut dyn BufRead,
    pub output: &'a mut dyn Write,
    pub pause: &'a str,
    pub line: Vec<u8>,
}

impl Pipe<'_> {
    pub fn emit(&mut self, value: &Value) -> Result<()> {
        serde_json::to_writer(&mut *self.output, value)?;
        self.output.write_all(b"\n")?;
        Ok(self.output.flush()?)
    }

    pub fn next(&mut self) -> Result<Option<Command>> {
        self.line.clear();
        if self
            .input
            .take(FRAME + 1)
            .read_until(b'\n', &mut self.line)?
            == 0
        {
            return Ok(None);
        }
        if self.line.len() as u64 > FRAME || self.line.last() != Some(&b'\n') {
            return Err("incomplete or oversized job frame".into());
        }
        Ok(Some(
            serde_json::from_slice(&self.line).map_err(|_| "invalid job frame")?,
        ))
    }

    pub fn check(&mut self, app: &mut Authority, id: u64, boundary: Boundary) -> Result<()> {
        // A matching denial leaves the stream aligned. Losing framing or the
        // request/response pairing retires the connection, including any tail.
        match self.exchange(app, id, boundary) {
            Ok(true) => Ok(()),
            Ok(false) => Err("permission revoked".into()),
            Err(_) => Err(io::Error::from(io::ErrorKind::ConnectionAborted).into()),
        }
    }

    fn exchange(&mut self, app: &mut Authority, id: u64, boundary: Boundary) -> Result<bool> {
        match boundary {
            Boundary::Hold(stage) if self.pause != stage => return Ok(true),
            Boundary::Hold(_) => {
                self.pause = "";
                self.emit(&json!({"type":"paused","state":app.snapshot()?}))?;
            }
            Boundary::Authorize(operation) => {
                self.emit(&json!({"type":"authorize","id":id,"operation":operation}))?
            }
        }
        // The current call owns the pipe until it drains. Owner-only controls
        // remain available, even if an interrupted callback is paused.
        let mut cancelled = false;
        loop {
            let next = self.next()?.ok_or("owner left")?;
            match next {
                Command::Cancel { id: active } if active == id => cancelled = true,
                Command::Resume {} if matches!(boundary, Boundary::Hold(_)) => break,
                Command::Approval {
                    id: active,
                    operation,
                    allowed,
                } if active == id
                    && matches!(boundary, Boundary::Authorize(expected) if expected == operation) =>
                {
                    cancelled |= !allowed;
                    break;
                }
                other => self.emit(&app.control(other)?)?,
            }
        }
        Ok(!cancelled)
    }
}

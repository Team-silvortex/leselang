//! Optional, synchronous observations shared with non-Rust hosts.
//! A subscriber receives borrowed metadata only and owns retention and I/O.

use std::{
    cell::Cell,
    fmt,
    panic::{AssertUnwindSafe, catch_unwind},
};

/// Subscribe to this severity and higher. Levels are ordered by severity.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub enum LogLevel {
    Debug,
    Info,
    Warn,
    Error,
}

impl LogLevel {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Debug => "debug",
            Self::Info => "info",
            Self::Warn => "warn",
            Self::Error => "error",
        }
    }
}

/// Observations at the owning runtime boundary, including recoverable refusals.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum LogEvent {
    SessionStarted,
    EffectRequested,
    EffectAuthorized,
    EffectDispatched,
    EffectAccepted,
    EffectRejected,
    LogTruncated,
    SessionCompleted,
    SessionCancelled,
    SessionFailed,
}

impl LogEvent {
    pub const fn level(self) -> LogLevel {
        match self {
            Self::EffectRequested
            | Self::EffectAuthorized
            | Self::EffectDispatched
            | Self::EffectAccepted => LogLevel::Debug,
            Self::SessionStarted | Self::SessionCompleted => LogLevel::Info,
            Self::SessionCancelled | Self::EffectRejected | Self::LogTruncated => LogLevel::Warn,
            Self::SessionFailed => LogLevel::Error,
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::SessionStarted => "session_started",
            Self::EffectRequested => "effect_requested",
            Self::EffectAuthorized => "effect_authorized",
            Self::EffectDispatched => "effect_dispatched",
            Self::EffectAccepted => "effect_accepted",
            Self::EffectRejected => "effect_rejected",
            Self::LogTruncated => "log_truncated",
            Self::SessionCompleted => "session_completed",
            Self::SessionCancelled => "session_cancelled",
            Self::SessionFailed => "session_failed",
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum LogStage {
    Poll,
    Authorize,
    Dispatch,
    Accept,
    Cancel,
    Output,
}

impl LogStage {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Poll => "poll",
            Self::Authorize => "authorize",
            Self::Dispatch => "dispatch",
            Self::Accept => "accept",
            Self::Cancel => "cancel",
            Self::Output => "output",
        }
    }
}

/// Metadata for a single observation. Display emits one versioned JSON object.
/// Operation names come from the registered catalog, never from evaluated operands.
#[derive(Clone, Copy, Debug)]
#[non_exhaustive]
pub struct LogRecord<'a> {
    pub session_id: &'a str,
    pub level: LogLevel,
    pub event: &'static str,
    pub fuel_remaining: u64,
    pub effect_index: Option<u64>,
    pub operation: Option<&'a str>,
    pub stage: Option<LogStage>,
}

impl fmt::Display for LogRecord<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            r#"{{"schema_version":1,"kind":"lese_log","session_id":{},"level":"{}","event":{},"fuel_remaining":{}"#,
            JsonString(self.session_id),
            self.level.as_str(),
            JsonString(self.event),
            self.fuel_remaining
        )?;
        if let Some(index) = self.effect_index {
            write!(f, r#","effect_index":{index}"#)?;
        }
        if let Some(operation) = self.operation {
            write!(f, r#","operation":{}"#, JsonString(operation))?;
        }
        if let Some(stage) = self.stage {
            write!(f, r#","stage":"{}""#, stage.as_str())?;
        }
        f.write_str("}")
    }
}

struct JsonString<'a>(&'a str);

impl fmt::Display for JsonString<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("\"")?;
        let mut start = 0;
        for (index, byte) in self.0.bytes().enumerate() {
            if byte <= 0x1f || matches!(byte, b'"' | b'\\') {
                f.write_str(&self.0[start..index])?;
                match byte {
                    b'"' => f.write_str("\\\"")?,
                    b'\\' => f.write_str("\\\\")?,
                    control => write!(f, "\\u{control:04x}")?,
                }
                start = index + 1;
            }
        }
        f.write_str(&self.0[start..])?;
        f.write_str("\"")
    }
}

/// A host-chosen, opaque correlation label must consist of 1–64 ASCII letters,
/// digits, underscores, hyphens or dots. It carries no execution authority.
pub fn valid_session_id(id: &str) -> bool {
    (1..=64).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct InvalidSessionId;

impl fmt::Display for InvalidSessionId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("expected a 1–64 byte session ID using ASCII letters, digits, _, - or .")
    }
}

impl std::error::Error for InvalidSessionId {}

/// A session-local subscription. Filtered events do not construct records.
/// Delivery runs on the caller's stack. An unwinding observer is detached.
/// If dropping its panic payload panics again, a non-string secondary payload
/// is intentionally leaked to bound cleanup. Process aborts cannot be caught.
/// Hosts control sink cost, failure handling and storage.
#[derive(Clone)]
pub struct SessionLog<'a> {
    session_id: &'a str,
    minimum: LogLevel,
    sink: &'a dyn Fn(LogRecord<'_>),
    detached: Cell<bool>,
}

impl<'a> SessionLog<'a> {
    pub fn new(
        session_id: &'a str,
        minimum: LogLevel,
        sink: &'a dyn Fn(LogRecord<'_>),
    ) -> Result<Self, InvalidSessionId> {
        if !valid_session_id(session_id) {
            return Err(InvalidSessionId);
        }
        Ok(Self {
            session_id,
            minimum,
            sink,
            detached: Cell::new(false),
        })
    }

    pub fn enabled(&self, level: LogLevel) -> bool {
        level >= self.minimum && !self.detached.get()
    }

    /// Emit only at an observed boundary. Supply the one-based index and
    /// registered operation name together, and a stage for a refusal or failure.
    pub fn emit(
        &self,
        event: LogEvent,
        fuel_remaining: u64,
        effect: Option<(u64, &str)>,
        stage: Option<LogStage>,
    ) {
        if !self.enabled(event.level()) {
            return;
        }
        let record = LogRecord {
            session_id: self.session_id,
            level: event.level(),
            event: event.as_str(),
            fuel_remaining,
            effect_index: effect.map(|(index, _)| index),
            operation: effect.map(|(_, name)| name),
            stage,
        };
        if let Err(payload) = catch_unwind(AssertUnwindSafe(|| (self.sink)(record))) {
            self.detached.set(true);
            dispose_sink_panic(payload);
        }
    }
}

#[cold]
fn dispose_sink_panic(payload: Box<dyn std::any::Any + Send>) {
    // A sink's panic payload can itself panic in Drop. Protect the receipt
    // or original host panic while still running that destructor once.
    if let Err(secondary) = catch_unwind(AssertUnwindSafe(|| drop(payload)))
        && !secondary.is::<String>()
        && !secondary.is::<&'static str>()
    {
        // Dropping an unknown secondary payload could repeat indefinitely.
        // Leave only that payload allocated.
        std::mem::forget(secondary);
    }
}

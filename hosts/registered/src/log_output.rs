//! Bounded JSON Lines output shared by the worker and in-page Wasm instance.
use crate::logging::{LogEvent, LogRecord};
use std::{cell::Cell, io::Write};

/// Keep observer output inside the 128 KiB worker stderr limit, reserving
/// room for a truncation notice, the terminal event and process diagnostics.
#[derive(Default)]
pub struct LogLines {
    used: Cell<usize>,
    truncated: Cell<bool>,
}

impl LogLines {
    const BUDGET: usize = 96 * 1024;

    pub fn write(&self, mut record: LogRecord<'_>, writer: &mut impl Write) {
        let terminal = matches!(
            record.event,
            "session_completed" | "session_failed" | "session_cancelled"
        );
        if !terminal && self.truncated.get() {
            return;
        }
        let line = format!("{record}\n");
        if terminal || self.used.get() + line.len() <= Self::BUDGET {
            self.used.set(self.used.get() + line.len());
            let _ = writer.write_all(line.as_bytes());
        } else {
            self.truncated.set(true);
            record.event = LogEvent::LogTruncated.as_str();
            record.level = LogEvent::LogTruncated.level();
            record.effect_index = None;
            record.operation = None;
            record.stage = None;
            let _ = writeln!(writer, "{record}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::logging::{LogLevel, LogStage, SessionLog};
    use std::cell::RefCell;

    #[test]
    fn budget_reports_truncation_once_and_reserves_the_terminal_record() {
        let output = RefCell::new(Vec::new());
        let lines = LogLines::default();
        let sink = |row: LogRecord<'_>| lines.write(row, &mut *output.borrow_mut());
        let log = SessionLog::new("bounded", LogLevel::Debug, &sink).unwrap();
        for index in 1..=2000 {
            log.emit(
                LogEvent::EffectRequested,
                100,
                Some((index, "gui.find")),
                None,
            );
        }
        log.emit(
            LogEvent::SessionFailed,
            0,
            Some((2000, "gui.find")),
            Some(LogStage::Dispatch),
        );
        let bytes = output.into_inner();
        assert!(bytes.len() < 98 * 1024);
        let raw = String::from_utf8(bytes).unwrap();
        let events = raw
            .lines()
            .map(|line| serde_json::from_str::<serde_json::Value>(line).unwrap())
            .collect::<Vec<_>>();
        assert_eq!(
            events
                .iter()
                .filter(|r| r["event"] == "log_truncated")
                .count(),
            1
        );
        assert_eq!(events[events.len() - 2]["level"], "warn");
        assert_eq!(events.last().unwrap()["event"], "session_failed");
    }
}

use leselang_vm::{
    embedding::Request,
    logging::{LogEvent, LogStage, SessionLog},
};
use std::{fmt::Write as _, io::Write};

/// Observations from one CLI session. The sink never receives an execution token.
pub(super) struct Trace<'out, 'source, 'log> {
    output: Option<&'out mut dyn Write>,
    path: &'source str,
    source: &'source str,
    effect_index: u64,
    active_fields: Option<String>,
    log: Option<SessionLog<'log>>,
    log_operation: String,
}

impl<'out, 'source, 'log> Trace<'out, 'source, 'log> {
    pub(super) fn new(
        output: Option<&'out mut dyn Write>,
        path: &'source str,
        source: &'source str,
        log: Option<SessionLog<'log>>,
    ) -> Self {
        Self {
            output,
            path,
            source,
            effect_index: 0,
            active_fields: None,
            log,
            log_operation: String::new(),
        }
    }

    pub(super) fn requested(&mut self, request: &Request, fuel: u64) {
        if self.output.is_none() && self.log.is_none() {
            return;
        }
        self.effect_index += 1;
        if self.log.is_some() {
            self.log_operation.clear();
            self.log_operation.push_str(request.operation());
        }
        if self.output.is_some() {
            let location = super::diagnostics::json_source_fields(
                Some(self.path),
                self.source,
                Some(request.source_span()),
            );
            self.active_fields = Some(format!(
                r#","effect_index":{},"operation":{},{location}"#,
                self.effect_index,
                super::quoted(request.operation()),
            ));
        }
        self.event(LogEvent::EffectRequested, fuel);
    }

    pub(super) fn accepted(&mut self, fuel: u64) {
        self.event(LogEvent::EffectAccepted, fuel);
        self.log_operation.clear();
        self.active_fields = None;
    }

    pub(super) fn event(&mut self, event: LogEvent, fuel: u64) {
        self.record(event, fuel, None);
    }

    pub(super) fn failed(&mut self, stage: LogStage, code: &str, fuel: u64) {
        self.record(LogEvent::SessionFailed, fuel, Some((stage, code)));
    }

    fn record(&mut self, event: LogEvent, fuel: u64, failure: Option<(LogStage, &str)>) {
        if let Some(log) = &self.log {
            let effect = (!self.log_operation.is_empty())
                .then_some((self.effect_index, self.log_operation.as_str()));
            log.emit(event, fuel, effect, failure.map(|(stage, _)| stage));
        }
        let Some(output) = self.output.as_deref_mut() else {
            return;
        };
        let event = event.as_str();
        let mut line = format!(
            r#"{{"schema_version":1,"kind":"effect_trace","event":"{event}","fuel_remaining":{fuel}"#
        );
        if let Some(fields) = &self.active_fields {
            line.push_str(fields);
        }
        if let Some((stage, code)) = failure {
            let stage = stage.as_str();
            write!(line, r#","stage":"{stage}","code":{}"#, super::quoted(code))
                .expect("write to String");
        }
        line.push_str("}\n");
        // A closed diagnostic stream cannot stop, replay or accept host work.
        if output
            .write_all(line.as_bytes())
            .and_then(|()| output.flush())
            .is_err()
        {
            self.output = None;
        }
    }
}

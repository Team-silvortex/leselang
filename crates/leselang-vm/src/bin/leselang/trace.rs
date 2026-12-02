use leselang_vm::embedding::Request;
use std::{fmt::Write as _, io::Write};

/// Observations from one CLI session. The sink never receives an execution token.
pub(super) struct Trace<'out, 'source> {
    output: Option<&'out mut dyn Write>,
    path: &'source str,
    source: &'source str,
    effect_index: u64,
    active_fields: Option<String>,
}

impl<'out, 'source> Trace<'out, 'source> {
    pub(super) fn new(
        output: Option<&'out mut dyn Write>,
        path: &'source str,
        source: &'source str,
    ) -> Self {
        Self {
            output,
            path,
            source,
            effect_index: 0,
            active_fields: None,
        }
    }

    pub(super) fn requested(&mut self, request: &Request, fuel: u64) {
        if self.output.is_some() {
            self.effect_index += 1;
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
            self.event("effect_requested", fuel);
        }
    }

    pub(super) fn accepted(&mut self, fuel: u64) {
        self.event("effect_accepted", fuel);
        self.active_fields = None;
    }

    pub(super) fn event(&mut self, event: &str, fuel: u64) {
        self.record(event, fuel, None);
    }

    pub(super) fn failed(&mut self, stage: &str, code: &str, fuel: u64) {
        self.record("session_failed", fuel, Some((stage, code)));
    }

    fn record(&mut self, event: &str, fuel: u64, failure: Option<(&str, &str)>) {
        let Some(output) = self.output.as_deref_mut() else {
            return;
        };
        let mut line = format!(
            r#"{{"schema_version":1,"kind":"effect_trace","event":"{event}","fuel_remaining":{fuel}"#
        );
        if let Some(fields) = &self.active_fields {
            line.push_str(fields);
        }
        if let Some((stage, code)) = failure {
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

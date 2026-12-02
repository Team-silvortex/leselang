use super::{
    EffectSessionEnd, Error, Fuel, Host, Identity, Program, ScalarValue, Session, StartError,
};
use crate::logging::{LogEvent, LogStage, SessionLog};

impl<'a> Host<'a> {
    /// Start an observed local scope. The subscriber runs after actual VM boundaries.
    pub fn start_logged<'h, 'p>(
        &'h self,
        program: &'p Program,
        grants: &[&str],
        fuel: Fuel,
        log: SessionLog<'h>,
    ) -> Result<Session<'p, 'h, 'a>, Error> {
        self.start(program, grants, fuel)
            .map(|session| session.with_log(log))
    }

    /// Start an observed task. Input admission failures precede creation of a session.
    pub fn start_with_arguments_logged<'h, 'p>(
        &'h self,
        program: &'p Program,
        arguments: Vec<(String, ScalarValue)>,
        grants: &[&str],
        fuel: Fuel,
        log: SessionLog<'h>,
    ) -> Result<Session<'p, 'h, 'a>, StartError> {
        self.start_with_arguments(program, arguments, grants, fuel)
            .map(|session| session.with_log(log))
    }
}

impl<'h> Session<'_, 'h, '_> {
    fn with_log(mut self, log: SessionLog<'h>) -> Self {
        log.emit(LogEvent::SessionStarted, self.fuel_remaining(), None, None);
        self.log = Some(log);
        self
    }

    pub(super) fn log_effect(
        &self,
        event: LogEvent,
        effect: Option<(u64, usize)>,
        stage: Option<LogStage>,
    ) {
        if let Some(log) = &self.log
            && log.enabled(event.level())
        {
            let metadata = effect
                .map(|(index, op)| (index, self.environment.host.operations[op].name.as_ref()));
            log.emit(event, self.fuel_remaining(), metadata, stage);
        }
    }

    // A terminal boundary is observable once, including when the driver polls again.
    pub(super) fn log_terminal(
        &mut self,
        end: EffectSessionEnd,
        effect: Option<(u64, usize)>,
        stage: Option<LogStage>,
    ) {
        let event = match end {
            EffectSessionEnd::Completed => LogEvent::SessionCompleted,
            EffectSessionEnd::Cancelled => LogEvent::SessionCancelled,
            EffectSessionEnd::Failed | EffectSessionEnd::HostUncertain => LogEvent::SessionFailed,
        };
        self.log_effect(event, effect, stage);
        self.log = None;
    }

    // Refused handles may belong to a different host, catalog or execution.
    pub(super) fn local_effect(&self, identity: &Identity) -> Option<(u64, usize)> {
        (identity.lease.same_scope(&self.environment.lease)
            && self.environment.serial.get() == identity.serial)
            .then_some((identity.serial, identity.operation))
    }
}

//! Optional monotonic measurements for one worker execution.
use crate::Transport;
use serde_json::{Value, json};
use std::{
    cell::Cell,
    time::{Duration, Instant},
};

#[derive(Default)]
pub(crate) struct PhaseTimings {
    compile: Cell<Option<Duration>>,
    vm_local: Cell<Option<Duration>>,
    pub(crate) effects_accepted: Cell<u32>,
    exchange: Cell<Duration>,
    count: Cell<u32>,
}

/// Records preparation even when source checking or argument binding returns early.
pub(crate) struct CompileTimer<'a> {
    elapsed: &'a Cell<Option<Duration>>,
    started: Instant,
}

impl Drop for CompileTimer<'_> {
    fn drop(&mut self) {
        self.elapsed.set(Some(self.started.elapsed()));
    }
}

impl PhaseTimings {
    pub(crate) fn start_compile(&self) -> CompileTimer<'_> {
        CompileTimer {
            elapsed: &self.compile,
            started: Instant::now(),
        }
    }

    pub(crate) fn measure_vm<T>(&self, drive: impl FnOnce() -> T) -> T {
        let previous = self.exchange.get();
        let start = Instant::now();
        let result = drive();
        // Only the round trips within drive are nested inside this interval.
        // The registered GUI also exchanges outside drive during setup and verification.
        self.vm_local.set(Some(
            start
                .elapsed()
                .saturating_sub(self.exchange.get() - previous),
        ));
        result
    }

    pub(crate) fn gui_report(&self) -> Value {
        json!({
            "compile_ns": self.compile.get().unwrap_or_default().as_nanos(),
            "vm_local_ns": self.vm_local.get().unwrap_or_default().as_nanos(),
            "exchange_ns": self.exchange.get().as_nanos(),
            "exchange_count": self.count.get()
        })
    }

    pub(crate) fn operations_report(&self) -> Value {
        json!({
            "compile_ns": self.compile.get().map(|v| v.as_nanos()),
            "vm_local_ns": self.vm_local.get().map(|v| v.as_nanos()),
            "exchange_ns": self.exchange.get().as_nanos(),
            "exchange_count": self.count.get(),
            "effects_accepted": self.effects_accepted.get(),
        })
    }
}

pub(crate) struct ProfiledTransport<'a> {
    pub(crate) inner: &'a mut dyn Transport,
    pub(crate) profile: &'a PhaseTimings,
}

impl Transport for ProfiledTransport<'_> {
    fn exchange(&mut self, request: Value) -> Result<Value, String> {
        let start = Instant::now();
        let result = self.inner.exchange(request);
        self.profile
            .exchange
            .set(self.profile.exchange.get() + start.elapsed());
        self.profile.count.set(self.profile.count.get() + 1);
        result
    }

    fn is_live(&self) -> bool {
        self.inner.is_live()
    }
}

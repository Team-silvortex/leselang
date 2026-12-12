//! Optional local liveness at existing execution boundaries, not a state machine.

use leselang_runtime_core::{Fuel, LocalExecutionScope, ScopeFrame, with_owned_scope_state};

pub(crate) fn closed(scope: Option<&LocalExecutionScope>) -> bool {
    scope.is_some_and(|scope| !scope.is_open())
}

pub(crate) struct CallFence<'scope> {
    scope: Option<&'scope LocalExecutionScope>,
}

impl<'scope> CallFence<'scope> {
    pub(crate) fn new(scope: Option<&'scope LocalExecutionScope>) -> Self {
        Self { scope }
    }

    pub(crate) fn close(&self) {
        if let Some(scope) = self.scope {
            scope.close();
        }
    }

    pub(crate) fn finish(mut self) {
        self.scope = None;
    }

    /// Keep the result in a local until all retained owners are released.
    /// Moving the fence after the result makes it revoke first on unwind.
    pub(crate) fn finish_after<Value, Error, Owners>(
        self,
        output: Result<Value, Error>,
        owners: Owners,
    ) -> Result<Value, Error> {
        let fence = self;
        if output.is_err() {
            fence.close();
        }
        drop(owners);
        fence.finish();
        output
    }

    /// Keep the fence armed through suffix and prefix disposal. On cleanup
    /// unwind, tuple fields drop in order, revoking before the unpublished
    /// output is discarded. A body error or panic revokes before cleanup.
    pub(crate) fn with_bindings<'names, Value, Output, Error>(
        owner: Option<&'scope LocalExecutionScope>,
        bindings: Vec<(&'names str, Value)>,
        fuel: &mut Fuel,
        body: impl FnOnce(&mut ScopeFrame<'_, 'names, Value>, &mut Fuel) -> Result<Output, Error>,
    ) -> Result<Output, Error> {
        let (fence, output) = with_owned_scope_state(bindings, fuel, |scope, fuel| {
            let fence = Self::new(owner);
            let output = body(scope, fuel)?;
            Ok::<_, Error>((fence, output))
        })?;
        fence.finish();
        Ok(output)
    }

    // Use only at a terminal slice boundary, not inside language error recovery.
    pub(crate) fn run<Value, Error>(
        scope: Option<&'scope LocalExecutionScope>,
        work: impl FnOnce() -> Result<Value, Error>,
    ) -> Result<Value, Error> {
        let fence = Self::new(scope);
        let output = work();
        if output.is_err() {
            fence.close();
        }
        fence.finish();
        output
    }
}

impl Drop for CallFence<'_> {
    fn drop(&mut self) {
        self.close();
    }
}

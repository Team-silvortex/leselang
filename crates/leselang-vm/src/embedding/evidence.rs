//! Host-local evidence for verification. Never part of the VM's result or log.
use super::{
    EffectSessionEnd, EffectSessionStatus, Error, HostFailure, Receipt, ScalarType, ScalarValue,
    Session,
};
use crate::native::hir::pure_typing::valid_local_name;

/// Explicit failure of an interruptible operation. Ordinary host failures
/// retain their original classification and never supply an interruption.
#[derive(Debug)]
pub struct OperationFailure(pub(super) FailureKind);

#[derive(Debug)]
pub(super) enum FailureKind {
    Host(HostFailure),
    Interrupt(String),
}

impl From<HostFailure> for OperationFailure {
    fn from(failure: HostFailure) -> Self {
        Self(FailureKind::Host(failure))
    }
}

impl OperationFailure {
    /// End this run with an uncertain outcome and a public Lese identifier.
    /// Invalid or reserved codes still end the run but expose no reason.
    pub fn interrupt(code: &str) -> Self {
        if valid_local_name(code) && !code.starts_with("_lese_") {
            Self(FailureKind::Interrupt(code.to_owned()))
        } else {
            HostFailure::Uncertain("operation_failed".into()).into()
        }
    }
}

/// An application-declared reason for stopping an Effect. The code says
/// nothing about whether an external write committed.
#[derive(Debug, PartialEq, Eq)]
pub struct OperationInterruption {
    pub operation: String,
    pub request_id: u64,
    pub code: String,
}

/// One selected identifier in accepted Effect order. The request ID is the
/// original one-based serial. Integers keep every digit and absence stays None.
#[derive(Debug, PartialEq, Eq)]
pub struct OperationReceipt {
    pub operation: String,
    pub request_id: u64,
    pub value: Option<String>,
}

pub(super) enum Evidence {
    Collecting {
        selected: Vec<bool>,
        receipts: Vec<OperationReceipt>,
    },
    Interrupted(OperationInterruption),
}

impl Evidence {
    // The VM consumes the original value during acceptance. Prepare a bounded
    // copy locally and append it only after the full authority and type checks.
    pub(super) fn prepare(
        &self,
        session: &Session<'_, '_, '_>,
        receipt: &Receipt,
    ) -> Option<OperationReceipt> {
        let Self::Collecting { selected, .. } = self else {
            return None;
        };
        let (request_id, slot) = session.local_effect(&receipt.identity)?;
        if !selected[slot] || !receipt.value.is_bounded() {
            return None;
        }
        let value = match &receipt.value {
            ScalarValue::String(value) => Some(value.clone()),
            ScalarValue::Integer(value) => Some(value.to_string()),
            ScalarValue::OptionalString(value) => value.0.clone(),
            _ => return None,
        };
        Some(OperationReceipt {
            operation: session.environment.host.operations[slot].name.to_string(),
            request_id,
            value,
        })
    }
}

impl Session<'_, '_, '_> {
    /// Select distinct identifier-returning operations before the first poll.
    /// No names or values are retained by default. Selection grants no authority.
    pub fn enable_receipts(&mut self, operations: &[&str]) -> Result<(), Error> {
        if self.evidence.is_some()
            || self.status() != EffectSessionStatus::Ready
            || self.environment.serial.get() != 0
        {
            return Err(Error::InvalidState);
        }
        let catalog = &self.environment.host.operations;
        let mut selected = vec![false; catalog.len()];
        for name in operations {
            let Some(slot) = catalog.iter().position(|op| op.name.as_ref() == *name) else {
                return Err(Error::Execution("unknown receipt operation".into()));
            };
            if selected[slot]
                || !matches!(
                    catalog[slot].result_type,
                    ScalarType::Integer | ScalarType::String | ScalarType::OptionalString
                )
            {
                return Err(Error::Execution(
                    "duplicate or unsupported receipt operation".into(),
                ));
            }
            selected[slot] = true;
        }
        self.evidence = Some(Box::new(Evidence::Collecting {
            selected,
            receipts: Vec::new(),
        }));
        Ok(())
    }

    /// Transfer this run's selected results to the application verifier once.
    /// Returns None before success, after failure or cancellation, or if disabled.
    pub fn take_receipts(&mut self) -> Option<Vec<OperationReceipt>> {
        if self.status() != EffectSessionStatus::Terminal(EffectSessionEnd::Completed) {
            return None;
        }
        match *self.evidence.take()? {
            Evidence::Collecting { receipts, .. } => Some(receipts),
            Evidence::Interrupted(_) => None,
        }
    }

    /// Only an explicit interruption can supply a reason. This is independent
    /// of receipt selection and never derives a code from arbitrary error text.
    pub fn interruption(&self) -> Option<&OperationInterruption> {
        match self.evidence.as_deref() {
            Some(Evidence::Interrupted(reason)) => Some(reason),
            _ => None,
        }
    }
}

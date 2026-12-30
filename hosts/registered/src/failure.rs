//! Optional admission and execution diagnostics, separate from reports and wire authority.
use crate::Error;
use leselang_vm::embedding::diagnostics::SourceRange;
use leselang_vm::native::{
    core::CalculationFailure,
    hir::{
        effect_evaluation::EffectEvaluationFault,
        effect_stack::{EffectStackFailure, EffectStackFault},
        pure_evaluation::PureEvaluationFault,
    },
};

// Owned by one detailed call. The legacy and stdio paths pass no capture.
pub(crate) type SyntaxCapture = Option<(String, SourceRange)>;

/// An in-process v3 error. Display preserves the original error text.
/// Only the parser can supply a location, before the first transport request.
#[derive(Debug)]
pub struct RegisteredRunError {
    pub(crate) message: String,
    pub(crate) syntax: SyntaxCapture,
}

impl RegisteredRunError {
    /// First parser code and half-open range, if available. Lines and Unicode
    /// scalar columns start at one. This pair contains no source or arguments.
    pub fn first_syntax(&self) -> Option<(&str, SourceRange)> {
        self.syntax
            .as_ref()
            .map(|(code, range)| (code.as_str(), *range))
    }
}

impl std::fmt::Display for RegisteredRunError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for RegisteredRunError {}

/// Closed, host-selected failure categories. These never grant execution authority.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ExecutionFailureCode {
    Failed,
    ObjectUnavailable,
    FuelExhausted,
    DeadlineExceeded,
    ScopeClosed,
    Cancelled,
}

impl ExecutionFailureCode {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Failed => "execution_failed",
            Self::ObjectUnavailable => "execution_object_unavailable",
            Self::FuelExhausted => "execution_fuel_exhausted",
            Self::DeadlineExceeded => "execution_deadline_exceeded",
            Self::ScopeClosed => "execution_scope_closed",
            Self::Cancelled => "execution_cancelled",
        }
    }
}

/// A typed execution failure retaining the original legacy error text.
#[derive(Debug)]
pub struct ExecutionFailure {
    code: ExecutionFailureCode,
    message: String,
}

impl ExecutionFailure {
    /// For trusted host lifecycle branches with an independently known cause.
    pub fn new(code: ExecutionFailureCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    pub fn code(&self) -> ExecutionFailureCode {
        self.code
    }

    pub(super) fn from_poll(error: EffectStackFailure<Error>) -> Self {
        // The legacy display deliberately hides native payloads. Classify
        // the typed cause before projecting it to that same opaque message.
        let code = match &error {
            CalculationFailure::External(EffectStackFault::Control(
                EffectEvaluationFault::Native(Error::Fuel)
                | EffectEvaluationFault::Pure(PureEvaluationFault::FuelExhausted),
            )) => ExecutionFailureCode::FuelExhausted,
            _ => ExecutionFailureCode::Failed,
        };
        Self::new(code, format!("language execution failed: {error:?}"))
    }
}

impl std::fmt::Display for ExecutionFailure {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for ExecutionFailure {}

impl From<Error> for ExecutionFailure {
    fn from(error: Error) -> Self {
        // Classify while the native variant is still available. Transport text
        // may resemble a native message and must never select its category.
        let code = match &error {
            Error::Native("unknown registered object") => ExecutionFailureCode::ObjectUnavailable,
            Error::Fuel => ExecutionFailureCode::FuelExhausted,
            _ => ExecutionFailureCode::Failed,
        };
        Self::new(code, error.to_string())
    }
}

impl From<String> for ExecutionFailure {
    fn from(message: String) -> Self {
        Self::new(ExecutionFailureCode::Failed, message)
    }
}

impl From<&str> for ExecutionFailure {
    fn from(message: &str) -> Self {
        Self::new(ExecutionFailureCode::Failed, message)
    }
}

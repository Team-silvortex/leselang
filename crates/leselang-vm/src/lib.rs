#![forbid(unsafe_code)]
//! Host-neutral embedded entry points for explicitly adapted native hosts.
//!
//! Default and all-features builds execute in memory using HIR sessions.
//! Host adapters own product-specific evaluators and journals.
//!
//! ```compile_fail
//! use leselang_vm::Vm;
//! ```
//!
//! ```compile_fail
//! use leselang_vm::EffectOperation;
//! ```
//!
//! ```compile_fail
//! use leselang_vm::PresentationOperation;
//! ```

pub mod native;

/// Optional convenience adapter for local scalar hosts, using the native VM.
pub mod embedding;

/// Optional session-scoped, payload-free runtime observations.
pub mod logging;

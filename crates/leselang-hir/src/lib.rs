#![forbid(unsafe_code)]
//! Host-defined compilation, typed control IR and bounded in-memory execution.
//!
//! The crate exposes native compilation and session types. Host adapters own
//! operation catalogs, authority, dispatch, native work limits and
//! product-specific entry points.
//!
//! ```compile_fail
//! use leselang_hir::Effect;
//! ```
//!
//! ```compile_fail
//! use leselang_hir::lower;
//! ```
//!
//! ```compile_fail
//! use leselang_hir::host_call::HostOperation;
//! ```
//!
//! ```compile_fail
//! use leselang_hir::computation::Computation;
//! ```
//!
//! ```compile_fail
//! use leselang_hir::result_field::ResultField;
//! ```

pub use leselang_hir_core::*;

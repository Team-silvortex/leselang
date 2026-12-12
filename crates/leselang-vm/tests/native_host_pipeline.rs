//! Continuous two-host atomic and mixed-group pipelines through the native VM facade.
//! Durable recovery, full language parity and real GUI integration remain separate gates.
#[path = "support/native_checkpoint.rs"]
mod checkpoint_acceptance;

include!("../../../fixtures/rust/vm/native_host_pipeline/mod.rs");

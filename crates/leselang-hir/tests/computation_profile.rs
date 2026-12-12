//! This integration target is a separate crate: host policies must be implementable
//! without inherent impls on the foreign IR and without the product profile.
include!("../../../fixtures/rust/hir/computation_profile.rs");

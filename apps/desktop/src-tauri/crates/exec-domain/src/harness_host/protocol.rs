//! Strict runtime helpers around schema-generated Harness Host bindings.
//!
//! Generated types declare every wire shape. This facade owns strict decoding,
//! sequence validation, outbound constructors, and priority classification.

#![allow(
    clippy::clone_on_copy,
    clippy::derivable_impls,
    clippy::enum_variant_names,
    clippy::large_enum_variant
)]

include!(concat!(env!("OUT_DIR"), "/harness_protocol.generated.rs"));
include!("protocol_version.generated.rs");

mod decoder;
pub mod host;
mod sequence;

#[allow(unused_imports)]
pub use decoder::{decode, FrameError, MAX_FRAME_BYTES};
#[allow(unused_imports)]
pub use host::is_priority;
#[allow(unused_imports)]
pub use sequence::{EventScope, SequenceGuard, SequenceRejection};

#[cfg(test)]
mod secret_debug_tests;
#[cfg(test)]
mod tests;

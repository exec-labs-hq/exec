//! Lane A exports from generated protocol types.
//!
//! Identity is intentionally absent from these request bodies. The transport
//! authenticates a connection before it dispatches one of these envelopes.

pub use crate::generated::{UnaryFailure, UnaryRequest, UnaryResponse, UnarySuccess};

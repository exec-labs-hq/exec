//! The one connection engine used by every daemon transport.

mod frames;
mod model;
mod outbound;
mod requests;
mod serve;
mod session_publication;
mod voice_records;

pub(crate) use model::{AuthenticatedConnection, ConnectionIo, PrincipalSource};
pub(crate) use serve::{drain, serve_authenticated};

pub(crate) use serve::SubscriptionState;

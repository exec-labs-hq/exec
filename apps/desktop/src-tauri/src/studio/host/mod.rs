mod conflict;
mod connection;
pub(crate) mod errors;
mod framing;
mod host_log;
pub(crate) mod invalid_reason;
pub(crate) mod paths;
mod pending;
mod process;
mod process_observation;
#[cfg(test)]
pub(crate) mod test_child;

pub(crate) use conflict::CallFailure;
// Only owning tests name these through `host::`; production code uses `conflict::` paths.
#[cfg(test)]
pub(crate) use conflict::{LeaseConflict, LeaseScope};
pub(crate) use connection::{Connection, EventSink, RequestTicket};

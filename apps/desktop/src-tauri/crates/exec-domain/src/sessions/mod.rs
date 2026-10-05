//! Starting and stopping agent sessions as durable, idempotent requests.
//!
//! A start is a row, not a call: the table is the queue and the state machine,
//! so a crash is repaired by reading it. Loops use this to start the agent of a
//! Run, and later work can use it for any host-started session.

pub mod spec;

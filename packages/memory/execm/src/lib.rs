//! Library entrypoint for `execm`, the local memory engine.
//!
//! The binary target stays tiny and calls into this library. That keeps process
//! concerns (CLI parsing and the stdio daemon loop) separate from storage,
//! indexing, protocol DTOs, and future service-level CRUD code.
//!
//! Plain English: this file is the table of contents for the memory engine.
//! The executable starts here, then hands off to the command-line parser and
//! daemon loop; the rest of the modules keep doing the same storage/search work
//! they did before the split.

mod cache;
pub mod cancel;
pub mod cli;
mod code_index;
pub mod daemon;
mod extraction;
mod graph;
mod index;
mod model;
mod protocol;
pub(crate) mod service;
mod store;
mod vault;
mod vector;

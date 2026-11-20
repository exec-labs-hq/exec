//! The Exec MCP wire contract, shared by every party that speaks it.
//!
//! ```text
//!   agent ──stdio──▶ exec-mcp ──mcp.sock──▶ execd hub ──▶ tool providers
//!                    (framing, hello)       (jsonrpc, version, tool)
//! ```
//!
//! This crate performs no I/O of its own. It owns the shapes, the limits, and
//! the one bounded line reader, so the stub and the hub cannot drift apart.
//! Changes are additive: a new field is optional, a new error code is a new
//! variant, and an unknown one is read as `internal`.

pub mod canvas;
pub mod canvas_drawing;
pub mod external;
pub mod framing;
pub mod hello;
pub mod jsonrpc;
pub mod limits;
pub mod tool;
pub mod version;

/// The one server name every agent sees for Exec's tools.
pub const SERVER_NAME: &str = "exec";

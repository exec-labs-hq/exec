//! The tool contract every provider implements and every agent sees.

mod descriptor;
mod error;
mod outcome;
mod result;

pub use descriptor::{Effect, Scope, ToolClass, ToolDescriptor, ORCHESTRATION_READBACK_TOOL};
pub use error::{ErrorCode, ToolError};
pub use outcome::{ToolImage, ToolOutcome, ToolOutput, WireOutcome};
pub use result::call_result;

#[cfg(test)]
mod tests;

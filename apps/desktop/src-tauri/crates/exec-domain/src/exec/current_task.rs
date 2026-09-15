//! Durable, bounded declaration of the task an implementing agent chose.

mod parser;
mod storage;
mod types;

pub use storage::{prepare_declaration, read_declaration};
pub use types::CURRENT_TASK_IGNORE_RULE;
pub use types::{CurrentTaskDeclaration, CurrentTaskRead, DeclaredStatus};

#[cfg(test)]
mod tests;

//! Built-in coding-agent skills published into compatible local agent folders.
//!
//! Publishing and repair are intentionally separate from the immutable skill
//! catalog so filesystem ownership rules stay narrow and auditable.

mod catalog;
mod files;
mod planning;
mod publish;

#[cfg(test)]
mod tests;

pub use catalog::{skill_body, skill_files, SkillFile};
pub use publish::{publish_first_use, publish_user_skill, repair};

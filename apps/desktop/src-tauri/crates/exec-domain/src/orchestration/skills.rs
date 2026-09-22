//! Built-in coding-agent skills published into compatible local agent folders.
//!
//! Publishing and repair are intentionally separate from the immutable skill
//! catalog so filesystem ownership rules stay narrow and auditable.

mod catalog;
mod discovery;
mod files;
mod planning;
mod publish;

#[cfg(test)]
mod discovery_tests;
#[cfg(test)]
mod tests;

pub use catalog::{builtin_protocol_body, skill_body, skill_files, SkillFile};
pub use discovery::{discover_all_skills, find_skill_body, DiscoveredSkill};
pub use publish::{
    publish_first_use, publish_review_skill, publish_user_skill, publish_worker_skill, repair,
};

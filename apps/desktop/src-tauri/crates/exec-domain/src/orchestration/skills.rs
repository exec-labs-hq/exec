//! Built-in coding-agent skills published into compatible local agent folders.
//!
//! Publishing and repair are intentionally separate from the immutable skill
//! catalog so filesystem ownership rules stay narrow and auditable.

mod artifacts_guide;
mod browse;
mod builtin_metadata;
mod canvas_guide;
mod catalog;
mod computer_use;
mod discovery;
mod files;
mod loops_guide;
mod memory_guide;
mod orchestrator;
mod personal_coordinator;
mod planner_guide;
mod planning_driver;
mod planning_py_commands;
mod planning_py_grammar;
mod planning_py_store;
mod publish;
mod reviewer_guide;
mod video_guide;

#[cfg(test)]
mod destination_tests;
#[cfg(test)]
mod discovery_tests;
#[cfg(test)]
mod memory_guide_contract_tests;
#[cfg(test)]
mod memory_guide_tests;
#[cfg(test)]
mod orchestrator_tests;
#[cfg(test)]
mod planning_driver_edge_tests;
#[cfg(test)]
mod planning_driver_flow_tests;
#[cfg(test)]
mod planning_driver_tests;
#[cfg(test)]
mod retired_skills_tests;
#[cfg(test)]
mod tests;

pub use browse::{list_skill_files, read_skill_file, BrowseError, SkillFileEntry};
pub use catalog::{skill_body, skill_files, SkillFile};
pub use discovery::{discover_all_skills, find_skill_body, DiscoveredSkill};
pub use publish::{
    publish_computer_use_skill, publish_first_use, publish_planner_guide, publish_reviewer_guide,
    publish_user_skill, repair,
};

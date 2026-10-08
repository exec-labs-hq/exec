//! Orchestration commands served by the daemon-owned brain.
//!
//! The desktop shell formerly composed authentication, cloud configuration,
//! durable orchestration state, and host events in one process. These focused
//! adapters retain those command contracts while keeping the daemon as the
//! sole owner of the portable services and data.

#[path = "orchestration/configuration.rs"]
mod configuration;
#[path = "orchestration/delegation.rs"]
pub(crate) mod delegation;
#[path = "orchestration/file_channel.rs"]
pub(crate) mod file_channel;
#[path = "orchestration/lifecycle.rs"]
pub(crate) mod lifecycle;
#[path = "orchestration/reads.rs"]
mod reads;
#[path = "orchestration/skills.rs"]
mod skills;
#[path = "orchestration/support.rs"]
mod support;
#[path = "orchestration/wake.rs"]
pub(crate) mod wake;
#[path = "orchestration/workers.rs"]
mod workers;

use exec_domain::reliability::ServiceError;

use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) fn supports(name: &str) -> bool {
    matches!(
        name,
        "orchestration_ask_parent"
            | "orchestration_builtin_roles"
            | "orchestration_delegation_catalog"
            | "orchestration_delete_role"
            | "orchestration_delete_skill"
            | "orchestration_get_settings"
            | "orchestration_get_thread"
            | "orchestration_install_skills"
            | "orchestration_known_models"
            | "orchestration_worker_models"
            | "orchestration_list_active"
            | "orchestration_list_all_skills"
            | "orchestration_list_skill_files"
            | "orchestration_read_skill_file"
            | "orchestration_list_roles"
            | "orchestration_list_skills"
            | "orchestration_publish_skill"
            | "orchestration_read_skill"
            | "orchestration_report_worker"
            | "run_acknowledge"
            | "run_delegation_status"
            | "run_list_workers"
            | "run_resume_wakes"
            | "orchestration_retry_worker"
            | "orchestration_save_role"
            | "orchestration_save_skill"
            | "orchestration_send_worker_message"
            | "orchestration_skill_status"
            | "orchestration_start_delegated_worker"
            | "orchestration_start_ephemeral_worker"
            | "orchestration_start_terminal_worker"
            | "orchestration_start_worker"
            | "orchestration_stop_preview"
            | "orchestration_stop_scope"
            | "orchestration_stop_worker"
            | "orchestration_thread_agents"
            | "orchestration_update_settings"
    )
}

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    match name {
        "orchestration_get_settings"
        | "orchestration_update_settings"
        | "orchestration_builtin_roles"
        | "orchestration_list_roles"
        | "orchestration_known_models"
        | "orchestration_worker_models"
        | "orchestration_save_role"
        | "orchestration_delete_role" => configuration::dispatch(services, context, name, payload),
        "orchestration_list_all_skills"
        | "orchestration_list_skill_files"
        | "orchestration_read_skill_file"
        | "orchestration_list_skills"
        | "orchestration_save_skill"
        | "orchestration_delete_skill"
        | "orchestration_publish_skill"
        | "orchestration_skill_status"
        | "orchestration_read_skill"
        | "orchestration_install_skills" => skills::dispatch(services, context, name, payload),
        "orchestration_get_thread"
        | "orchestration_list_active"
        | "orchestration_thread_agents"
        | "orchestration_delegation_catalog"
        | "run_delegation_status"
        | "run_list_workers" => reads::dispatch(services, context, name, payload),
        "orchestration_start_worker"
        | "orchestration_start_delegated_worker"
        | "orchestration_start_terminal_worker"
        | "orchestration_start_ephemeral_worker" => {
            workers::dispatch(services, context, name, payload)
        }
        "orchestration_retry_worker"
        | "orchestration_stop_preview"
        | "orchestration_stop_scope"
        | "orchestration_stop_worker"
        | "orchestration_send_worker_message"
        | "orchestration_report_worker"
        | "orchestration_ask_parent"
        | "run_acknowledge"
        | "run_resume_wakes" => lifecycle::dispatch(services, context, name, payload),
        other => Err(super::support::unsupported(other)),
    }
}

#[cfg(test)]
mod tests {
    use super::supports;

    #[test]
    fn exposes_the_complete_orchestration_unary_inventory() {
        let expected = [
            "orchestration_ask_parent",
            "orchestration_builtin_roles",
            "orchestration_delegation_catalog",
            "orchestration_delete_role",
            "orchestration_delete_skill",
            "orchestration_get_settings",
            "orchestration_get_thread",
            "orchestration_install_skills",
            "orchestration_known_models",
            "orchestration_worker_models",
            "orchestration_list_active",
            "orchestration_list_roles",
            "orchestration_list_skill_files",
            "orchestration_list_skills",
            "orchestration_read_skill_file",
            "orchestration_publish_skill",
            "orchestration_read_skill",
            "orchestration_report_worker",
            "orchestration_retry_worker",
            "orchestration_save_role",
            "orchestration_save_skill",
            "orchestration_send_worker_message",
            "orchestration_skill_status",
            "orchestration_start_delegated_worker",
            "orchestration_start_ephemeral_worker",
            "orchestration_start_terminal_worker",
            "orchestration_start_worker",
            "orchestration_stop_preview",
            "orchestration_stop_scope",
            "orchestration_stop_worker",
            "orchestration_thread_agents",
            "orchestration_update_settings",
            "run_acknowledge",
            "run_delegation_status",
            "run_list_workers",
            "run_resume_wakes",
        ];
        assert!(expected.iter().all(|name| supports(name)));
        assert!(!supports("orchestration_live_updates"));
        assert!(!supports("review_start_plan_batch"));
    }
}

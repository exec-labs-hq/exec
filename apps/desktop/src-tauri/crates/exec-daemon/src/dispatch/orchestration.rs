//! Orchestration commands served by the daemon-owned brain.
//!
//! The desktop shell formerly composed authentication, cloud configuration,
//! durable orchestration state, and host events in one process. These focused
//! adapters retain those command contracts while keeping the daemon as the
//! sole owner of the portable services and data.

#[path = "orchestration/configuration.rs"]
mod configuration;
#[path = "orchestration/lifecycle.rs"]
pub(crate) mod lifecycle;
#[path = "orchestration/messages.rs"]
mod messages;
#[path = "orchestration/reads.rs"]
mod reads;
#[path = "orchestration/roles_adhoc.rs"]
mod roles_adhoc;
#[path = "orchestration/skills.rs"]
mod skills;
#[path = "orchestration/support.rs"]
pub(crate) mod support;
#[path = "orchestration/swarm_switch.rs"]
mod swarm_switch;

use exec_domain::reliability::ServiceError;

use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) fn supports(name: &str) -> bool {
    matches!(
        name,
        "orchestration_builtin_roles"
            | "orchestration_children_page"
            | "orchestration_delete_role"
            | "orchestration_delete_skill"
            | "orchestration_get_settings"
            | "orchestration_get_skill"
            | "orchestration_get_swarm"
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
            | "orchestration_messages_list"
            | "orchestration_publish_skill"
            | "orchestration_raise_run_budget"
            | "orchestration_read_skill"
            | "run_acknowledge"
            | "run_list_workers"
            | "run_resume_wakes"
            | "orchestration_retry_worker"
            | "orchestration_save_adhoc_as_role"
            | "orchestration_save_role"
            | "orchestration_save_skill"
            | "orchestration_send"
            | "orchestration_set_swarm"
            | "orchestration_skill_status"
            | "orchestration_stop_preview"
            | "orchestration_stop_scope"
            | "orchestration_stop_worker"
            | "orchestration_thread_session_seen"
            | "orchestration_thread_sessions"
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
        "orchestration_messages_list"
        | "orchestration_send"
        | "orchestration_thread_sessions"
        | "orchestration_thread_session_seen" => {
            messages::dispatch(services, context, name, payload)
        }
        "orchestration_save_adhoc_as_role" | "orchestration_raise_run_budget" => {
            roles_adhoc::dispatch(services, context, name, payload)
        }
        "orchestration_list_all_skills"
        | "orchestration_list_skill_files"
        | "orchestration_read_skill_file"
        | "orchestration_list_skills"
        | "orchestration_get_skill"
        | "orchestration_save_skill"
        | "orchestration_delete_skill"
        | "orchestration_publish_skill"
        | "orchestration_skill_status"
        | "orchestration_read_skill"
        | "orchestration_install_skills" => skills::dispatch(services, context, name, payload),
        "orchestration_get_swarm" | "orchestration_set_swarm" => {
            swarm_switch::dispatch(services, context, name, payload)
        }
        "orchestration_children_page"
        | "orchestration_get_thread"
        | "orchestration_list_active"
        | "run_list_workers" => reads::dispatch(services, context, name, payload),
        "orchestration_retry_worker"
        | "orchestration_stop_preview"
        | "orchestration_stop_scope"
        | "orchestration_stop_worker"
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
            "orchestration_builtin_roles",
            "orchestration_children_page",
            "orchestration_delete_role",
            "orchestration_delete_skill",
            "orchestration_get_settings",
            "orchestration_get_skill",
            "orchestration_get_swarm",
            "orchestration_get_thread",
            "orchestration_install_skills",
            "orchestration_known_models",
            "orchestration_worker_models",
            "orchestration_list_active",
            "orchestration_list_roles",
            "orchestration_list_skill_files",
            "orchestration_list_skills",
            "orchestration_messages_list",
            "orchestration_read_skill_file",
            "orchestration_publish_skill",
            "orchestration_raise_run_budget",
            "orchestration_read_skill",
            "orchestration_retry_worker",
            "orchestration_save_adhoc_as_role",
            "orchestration_save_role",
            "orchestration_save_skill",
            "orchestration_send",
            "orchestration_set_swarm",
            "orchestration_skill_status",
            "orchestration_stop_preview",
            "orchestration_stop_scope",
            "orchestration_stop_worker",
            "orchestration_thread_session_seen",
            "orchestration_thread_sessions",
            "orchestration_update_settings",
            "run_acknowledge",
            "run_list_workers",
            "run_resume_wakes",
        ];
        assert!(expected.iter().all(|name| supports(name)));
        assert!(!supports("orchestration_live_updates"));
        assert!(!supports("review_start_plan_batch"));
    }
}

use exec_domain::orchestration::delegation::WorkerDelegationEnvironment;
use exec_domain::store::ThreadKind;
use exec_domain::VerifiedPrincipal;

use crate::services::Services;

pub(super) fn issue_session_delegation(
    services: &Services,
    principal: VerifiedPrincipal,
    thread_id: String,
    conversation_id: String,
) -> Option<WorkerDelegationEnvironment> {
    // Control runs require a project. Standalone Tasks open ordinary sessions.
    let thread = services
        .store
        .thread(&principal.user_id, &thread_id)
        .ok()??;
    if thread.kind != ThreadKind::Repository
        || thread.repository_id.is_none()
        || thread.state != "active"
    {
        return None;
    }
    services
        .delegations
        .issue_root(principal, thread_id, conversation_id)
        .ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn task_create_and_resume_do_not_receive_project_control_access() {
        let root = tempfile::tempdir().unwrap();
        let daemon = crate::boot::boot_test_fixture(root.path()).unwrap();
        daemon.services.store.lock_connection().unwrap().execute_batch(
            "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','qa@example.test',1,1);
             INSERT INTO threads(id,repository_id,kind,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
             VALUES('task-scope',NULL,'task','user-1','Tasks',1,1,1,'','/unused');
             INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
             VALUES('42','user-1','123','local','/unused','main',1,1);
             INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
             VALUES('project-scope','42','user-1','Code',1,1,1,'main','/unused');",
        ).unwrap();
        for conversation_id in ["new-task", "resumed-task"] {
            let principal = VerifiedPrincipal {
                user_id: "user-1".into(),
                organization_id: None,
                organization_role: None,
            };
            assert!(
                issue_session_delegation(
                    &daemon.services,
                    principal,
                    "task-scope".into(),
                    conversation_id.into(),
                )
                .is_none(),
                "standalone Tasks cannot allocate project control runs"
            );
        }
        let principal = VerifiedPrincipal {
            user_id: "user-1".into(),
            organization_id: None,
            organization_role: None,
        };
        assert!(
            issue_session_delegation(
                &daemon.services,
                principal,
                "project-scope".into(),
                "project-chat".into(),
            )
            .is_some(),
            "numeric project IDs still receive control access"
        );
        let principal = VerifiedPrincipal {
            user_id: "other-user".into(),
            organization_id: None,
            organization_role: None,
        };
        assert!(
            issue_session_delegation(
                &daemon.services,
                principal,
                "project-scope".into(),
                "foreign-chat".into(),
            )
            .is_none(),
            "foreign worktrees receive no capability"
        );
    }
}

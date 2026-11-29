//! The native harness dispatcher accepts only native harness bindings.

use exec_domain::reliability::ServiceError;
use exec_domain::store::Store;

pub(super) fn require_native_placement(
    store: &Store,
    user_id: &str,
    conversation_id: &str,
) -> Result<(), ServiceError> {
    let sandbox_binding = store
        .conversation_binding(user_id, conversation_id)
        .map_err(|_| ServiceError::internal())?
        .and_then(|binding| binding.adapter_version)
        .is_some_and(|adapter| adapter.starts_with("sandbox-podman-"));
    let sandbox_worker = store
        .orchestration_sandbox_worker(conversation_id)
        .map_err(|_| ServiceError::internal())?
        .is_some_and(|worker| worker.user_id == user_id);
    if sandbox_binding || sandbox_worker {
        return Err(ServiceError::new(
            "sandbox_session_managed",
            "This sandbox session is managed by its Run.",
            false,
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use exec_domain::store::ledger::NewConversationBinding;

    #[test]
    fn native_placement_refuses_saved_sandbox_bindings_and_keeps_normal_chats() {
        let store = Store::open_in_memory().unwrap();
        store.lock_connection().unwrap().execute_batch(
            "INSERT INTO users(id,email,updated_at,last_seen_at)
               VALUES('account','account@example.test',1,1);
             INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
               VALUES('repo','account','Fixture','local','/fixture-repo','main',1,1);
             INSERT INTO threads(id,user_id,repository_id,title,last_active,created_at,updated_at,branch,worktree_path,kind)
               VALUES('thread','account','repo','Fixture',1,1,1,'fixture','/fixture-repo','repository');"
        ).unwrap();
        for (id, version) in [
            ("sandbox", "sandbox-podman-v1"),
            ("host-chat", "native-fixture"),
        ] {
            store
                .create_conversation_binding(NewConversationBinding {
                    id,
                    thread_id: "thread",
                    user_id: "account",
                    title: "Fixture",
                    title_source: "generated",
                    harness_id: "codex",
                    selected_model_id: None,
                    adapter_version: Some(version),
                    transcript_protocol: "v2",
                    now: 1,
                })
                .unwrap();
        }
        let error = require_native_placement(&store, "account", "sandbox").unwrap_err();
        assert_eq!(error.code, "sandbox_session_managed");
        assert!(require_native_placement(&store, "account", "host-chat").is_ok());
        assert!(require_native_placement(&store, "account", "new-chat").is_ok());
    }
}

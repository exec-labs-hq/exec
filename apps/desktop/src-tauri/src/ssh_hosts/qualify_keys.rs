//! JSON field-key classification for host-qualified IDs and virtual POSIX paths.

pub(super) fn is_prose_key(key: &str) -> bool {
    matches!(
        key,
        "text"
            | "content"
            | "prompt"
            | "goal"
            | "message"
            | "body"
            | "diff"
            | "patch"
            | "data"
            | "query"
            | "title"
            | "name"
            | "description"
            | "summary"
            | "report"
    )
}

pub(super) fn is_strict_parent_entity_key(key: &str) -> bool {
    matches!(
        key,
        "repositoryId"
            | "repository_id"
            | "threadId"
            | "thread_id"
            | "loopId"
            | "loop_id"
            | "runId"
            | "run_id"
            | "conversationId"
            | "conversation_id"
            | "planId"
            | "plan_id"
    )
}

pub(super) fn is_path_key(key: &str) -> bool {
    matches!(
        key,
        "path"
            | "cwd"
            | "location"
            | "parent"
            | "parent_path"
            | "parentPath"
            | "root_path"
            | "rootPath"
            | "worktree_path"
            | "worktreePath"
            | "repository_path"
            | "repositoryPath"
            | "destination_path"
            | "destinationPath"
    )
}

pub(super) fn is_outbound_path_key(key: &str) -> bool {
    matches!(
        key,
        "path"
            | "cwd"
            | "rootPath"
            | "root_path"
            | "worktreePath"
            | "worktree_path"
            | "parentPath"
            | "parent_path"
            | "homePath"
            | "home_path"
            | "repositoriesRoot"
            | "repositories_root"
            | "repositoryPath"
            | "repository_path"
            | "destinationPath"
            | "destination_path"
            | "storagePath"
            | "storage_path"
            | "sandboxPatchPath"
            | "sandbox_patch_path"
            | "sourcePath"
            | "source_path"
    )
}

pub(super) fn is_non_entity_collection_key(parent_key: &str) -> bool {
    matches!(
        parent_key,
        "models" | "efforts" | "commands" | "configuration" | "skills" | "roles"
    )
}

pub(super) fn is_outbound_id_key(key: &str) -> bool {
    if matches!(
        key,
        "harnessId"
            | "harness_id"
            | "modelId"
            | "model_id"
            | "agentId"
            | "agent_id"
            | "clientId"
            | "client_id"
            | "requestId"
            | "request_id"
            | "organizationId"
            | "organization_id"
            | "userId"
            | "user_id"
            | "runnerInstanceId"
            | "runner_instance_id"
            | "enrollmentId"
            | "enrollment_id"
            | "sandboxContainerId"
            | "sandbox_container_id"
            | "nativeSessionId"
            | "native_session_id"
            | "execTurnId"
            | "exec_turn_id"
            | "versionId"
            | "version_id"
    ) {
        return false;
    }
    // A Plan reference names a folder relative to the owning project.
    matches!(
        key,
        "projectKey" | "project_key" | "resumedBy" | "resumed_by"
    ) || key.ends_with("Id")
        || key.ends_with("_id")
}

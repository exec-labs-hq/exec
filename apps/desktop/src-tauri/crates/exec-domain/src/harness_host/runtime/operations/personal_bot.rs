//! Explicit bot setup persists its private scope without starting any coding agent.
use super::super::*;
use crate::store::tasks::{PersonalBotProfile, PersonalIdentityError, PersonalIdentityResult};

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PersonalBotCreate {
    pub source_thread_id: Option<String>,
    pub conversation_id: String,
    pub harness_id: String,
    pub model_id: Option<String>,
    pub title: String,
    pub description: String,
    pub appearance: String,
}

pub async fn create(
    runtime: Arc<HarnessHostRuntime>,
    tasks: Arc<TaskService>,
    user: String,
    request: PersonalBotCreate,
) -> Result<PersonalIdentityResult, ServiceError> {
    validate_harness_selection(&request.harness_id, request.model_id.as_deref())?;
    if Uuid::parse_str(&request.conversation_id)
        .map(|id| id.to_string())
        .ok()
        .as_deref()
        != Some(request.conversation_id.as_str())
    {
        return Ok(Err(PersonalIdentityError::InvalidInput).into());
    }
    let profile = match (PersonalBotProfile {
        title: request.title,
        description: request.description,
        appearance: request.appearance,
    })
    .validated()
    {
        Ok(profile) => profile,
        Err(error) => return Ok(Err(error).into()),
    };
    let gate = runtime.attachment_gate(&user, &request.conversation_id);
    let _setup = gate.lock().await;
    tokio::task::spawn_blocking(move || {
        let result = (|| {
            let source = match request.source_thread_id {
                Some(source) => source,
                None => {
                    crate::tasks::load_tasks_for_user(&tasks, &runtime.store, &user, None, 1)
                        .map_err(|_| PersonalIdentityError::Failed)?
                        .scope_id
                }
            };
            let source = runtime
                .store
                .thread(&user, &source)
                .map_err(|_| PersonalIdentityError::Failed)?
                .ok_or(PersonalIdentityError::Unavailable)?;
            if source.kind != ThreadKind::Task || source.state != "active" {
                return Err(PersonalIdentityError::Unavailable);
            }
            tasks
                .create_personal_with_profile(
                    &runtime.store,
                    NewConversationBinding {
                        id: &request.conversation_id,
                        thread_id: &request.conversation_id,
                        user_id: &user,
                        title: &profile.title,
                        title_source: "user",
                        harness_id: &request.harness_id,
                        selected_model_id: request.model_id.as_deref(),
                        adapter_version: None,
                        transcript_protocol: "v2",
                        now: chrono::Utc::now().timestamp(),
                    },
                    Some(&profile),
                )
                .map_err(|_| PersonalIdentityError::Failed)?;
            runtime
                .store
                .personal_identity(&user, &request.conversation_id)
        })();
        result.into()
    })
    .await
    .map_err(|_| ServiceError::internal())
}

#[cfg(test)]
#[path = "personal_bot_tests.rs"]
mod tests;

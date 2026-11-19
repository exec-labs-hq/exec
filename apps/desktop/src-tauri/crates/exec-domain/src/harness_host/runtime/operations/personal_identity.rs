//! Account-scoped personal bot metadata; no session creation or foreground navigation.

use std::sync::Arc;

use super::super::HarnessHostRuntime;
use crate::reliability::ServiceError;
use crate::store::tasks::{
    PersonalDestinationPage, PersonalIdentityPatch, PersonalIdentityResult, PersonalNameMatch,
};

pub async fn get(
    runtime: Arc<HarnessHostRuntime>,
    user: String,
    id: String,
) -> Result<PersonalIdentityResult, ServiceError> {
    tokio::task::spawn_blocking(move || runtime.store.personal_identity_result(&user, &id))
        .await
        .map_err(|_| ServiceError::internal())
}

pub async fn update(
    runtime: Arc<HarnessHostRuntime>,
    user: String,
    id: String,
    patch: PersonalIdentityPatch,
) -> Result<PersonalIdentityResult, ServiceError> {
    tokio::task::spawn_blocking(move || {
        runtime
            .store
            .update_personal_identity(&user, &id, patch)
            .into()
    })
    .await
    .map_err(|_| ServiceError::internal())
}

pub async fn page(
    runtime: Arc<HarnessHostRuntime>,
    user: String,
    query: Option<String>,
    matching: PersonalNameMatch,
    cursor: Option<String>,
    limit: Option<i64>,
) -> Result<PersonalDestinationPage, ServiceError> {
    tokio::task::spawn_blocking(move || {
        runtime
            .store
            .personal_destination_page(
                &user,
                query.as_deref(),
                matching,
                cursor.as_deref(),
                limit.unwrap_or(16),
            )
            .map_err(|error| {
                use crate::store::tasks::PersonalIdentityError;
                let invalid = error == PersonalIdentityError::InvalidInput;
                ServiceError::new(
                    if invalid {
                        "personal_invalid_input"
                    } else {
                        "personal_unavailable"
                    },
                    if invalid {
                        "Choose a shorter bot name and try again."
                    } else {
                        "Couldn't read your bots. Try again."
                    },
                    !invalid,
                )
            })
    })
    .await
    .map_err(|_| ServiceError::internal())?
}

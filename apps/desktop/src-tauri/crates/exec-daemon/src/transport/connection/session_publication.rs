//! Native session frames: publication, the shell declaration, and its replies.
use crate::services::Services;
use crate::wire::{ClientTransportFrame, WirePrincipal};

pub(super) fn handle(frame: serde_json::Value, services: &Services, connection_id: &str) {
    if let Ok(ClientTransportFrame::SessionUpdate {
        session_epoch,
        principal,
    }) = serde_json::from_value(frame)
    {
        if !services
            .session
            .accepts_update(connection_id, session_epoch)
        {
            return;
        }
        let principal = principal.filter(valid_principal);
        let user = principal.as_ref().map(|p| p.user_id.as_str());
        if services.accounts.observe_session(user).is_err() {
            services.session.update(connection_id, session_epoch, None);
            return;
        }
        if !persist_public_user(services, principal.as_ref()) {
            return;
        }
        services.session.update(
            connection_id,
            session_epoch,
            principal.map(WirePrincipal::into_verified),
        );
    }
}

/// The channel offers credential and shell-effect answers, so it is the shell.
pub(super) fn declare_responder(services: &Services, connection_id: &str) {
    services.session.mark_responder(connection_id);
}

pub(super) fn credential_response(
    frame: serde_json::Value,
    services: &Services,
    connection_id: &str,
) {
    if let Ok(ClientTransportFrame::CredentialResponse {
        request_id,
        session_epoch,
        credential,
        unavailable_code: _,
    }) = serde_json::from_value(frame)
    {
        services
            .session
            .accept_credential(connection_id, request_id, session_epoch, credential);
    }
}

pub(super) fn shell_effect_response(
    frame: serde_json::Value,
    services: &Services,
    connection_id: &str,
) {
    if let Ok(ClientTransportFrame::ShellEffectResponse {
        request_id,
        session_epoch,
        result,
    }) = serde_json::from_value(frame)
    {
        services
            .session
            .accept_shell_effect(connection_id, request_id, session_epoch, result);
    }
}

fn persist_public_user(services: &Services, principal: Option<&WirePrincipal>) -> bool {
    let Some(user) = principal.and_then(|principal| principal.user.as_ref()) else {
        return true;
    };
    services.store.upsert_user(user).is_ok()
}

pub(super) fn valid_principal(principal: &WirePrincipal) -> bool {
    !principal.user_id.trim().is_empty()
        && principal.user_id.len() <= 256
        && principal
            .user
            .as_ref()
            .is_none_or(|user| user.id == principal.user_id)
        && principal
            .organization_id
            .as_ref()
            .is_none_or(|value| !value.trim().is_empty() && value.len() <= 256)
        && principal
            .organization_role
            .as_ref()
            .is_none_or(|value| !value.trim().is_empty() && value.len() <= 256)
}

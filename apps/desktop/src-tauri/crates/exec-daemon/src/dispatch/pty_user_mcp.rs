//! Only the current native person's top-level launch can read terminal tool settings.
use super::RequestContext;
use crate::services::Services;
use exec_domain::auth_session::AuthSessionPort;
use exec_domain::pty::TerminalUserMcp;

pub(super) fn capability(services: &Services, context: &RequestContext) -> Option<TerminalUserMcp> {
    if services
        .session
        .principal_for(&context.subscriber_id)
        .as_ref()
        != Some(&context.principal)
    {
        return None;
    }
    let lease = services.accounts.require(&context.principal.user_id).ok()?;
    let session = services.session.clone();
    let accounts = services.accounts.clone();
    let principal = context.principal.clone();
    let subscriber = context.subscriber_id.clone();
    Some(TerminalUserMcp::new(
        services.harness.secrets.clone(),
        move || {
            session.principal_for(&subscriber).as_ref() == Some(&principal)
                && accounts.validate(&lease).is_ok()
        },
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn terminal_user_mcp_remote_callers_never_receive_settings_authority() {
        let root = tempfile::tempdir().unwrap();
        let daemon = crate::boot::boot_test_fixture(root.path()).unwrap();
        let context = RequestContext {
            principal: exec_domain::VerifiedPrincipal {
                user_id: "user-1".into(),
                organization_id: None,
                organization_role: None,
            },
            subscriber_id: "remote".into(),
            control: None,
        };
        assert!(capability(&daemon.services, &context).is_none());
    }
}

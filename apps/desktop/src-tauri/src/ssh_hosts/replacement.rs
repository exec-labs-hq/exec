//! Explicit replacement of a saved host after a verified runner identity mismatch.

use std::sync::Arc;

use exec_domain::reliability::ServiceError;

use super::catalog_validation::endpoint_key;
use super::endpoint::validate_endpoint_fields;
use super::revocations::revoke_host_confirmed;
use super::router::SshHostRouter;
use super::types::{SshHostConnectInput, SshHostState};

pub(super) async fn retire_replaced_host(
    router: &Arc<SshHostRouter>,
    user_id: &str,
    auth_epoch: u64,
    input: &mut SshHostConnectInput,
) -> Result<(), ServiceError> {
    let host_id = input
        .host_id
        .as_deref()
        .ok_or_else(replacement_unavailable)?;
    if !input
        .expected_fingerprint
        .trim()
        .strip_prefix("SHA256:")
        .is_some_and(|digest| {
            !digest.is_empty()
                && digest.len() <= 64
                && digest
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'/' | b'+' | b'='))
        })
    {
        return Err(replacement_unavailable());
    }
    let endpoint = validate_endpoint_fields(
        &input.hostname,
        &input.username,
        input.port,
        input.auth_method,
        input.ssh_config_alias.as_deref(),
    )?;
    let requested = endpoint_key(
        &endpoint.username,
        &endpoint.hostname,
        endpoint.port,
        endpoint.ssh_config_alias.as_deref(),
    );
    router.commit_for_account(user_id, auth_epoch, || {
        let stored = router.catalog().get_for_user(user_id, host_id)?;
        let mismatch = matches!(
            router.live_slot_for(user_id, host_id, auth_epoch),
            Some((SshHostState::RunnerIdentityChanged, _, _))
        );
        if !mismatch || stored.normalized_endpoint_key() != requested {
            return Err(replacement_unavailable());
        }
        router.catalog().mark_revocation_pending(user_id, host_id)?;
        router.remove_host_cleanup(user_id, host_id);
        Ok(())
    })?;

    revoke_host_confirmed(router, user_id, auth_epoch, host_id).await?;
    // The ordinary connect path now proves the candidate again and mints a fresh ID.
    input.host_id = None;
    Ok(())
}

fn replacement_unavailable() -> ServiceError {
    ServiceError::new(
        "ssh_replacement_unavailable",
        "Verify a different runner at the saved SSH endpoint before replacing this host.",
        false,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ssh_hosts::catalog::SshHostCatalog;
    use crate::ssh_hosts::tests_aggregate::{attach_fake_host, signed_in_auth, spawn_fake_daemon};
    use crate::ssh_hosts::types::SshAuthMethod;

    #[tokio::test]
    async fn replacement_is_armed_by_a_verified_mismatch_and_cannot_reuse_the_old_id() {
        let root = tempfile::tempdir().unwrap();
        let home = root.path().join("home");
        std::fs::create_dir(&home).unwrap();
        let catalog = Arc::new(SshHostCatalog::open(&root.path().join("data"), &home).unwrap());
        let (local, _local_socket) = spawn_fake_daemon("replacement-local");
        let (remote, _remote_socket) = spawn_fake_daemon("replacement-old");
        let router = SshHostRouter::new_for_test(signed_in_auth("user_1"), catalog, local);
        let old = attach_fake_host(&router, 22, remote);
        let (_, _, epoch) = router.require_signed_in().unwrap();
        let mut input = SshHostConnectInput {
            host_id: Some(old.id.clone()),
            label: old.label,
            hostname: old.hostname,
            username: old.username,
            port: old.port,
            auth_method: SshAuthMethod::Agent,
            expected_fingerprint: "SHA256:fixture".into(),
            accept_fingerprint_change: true,
            identity_file: None,
            ssh_config_alias: None,
        };
        let old_id = old.id;
        let error = retire_replaced_host(&router, "user_1", epoch, &mut input)
            .await
            .unwrap_err();
        assert_eq!(error.code, "ssh_replacement_unavailable");
        assert!(router.catalog().get_for_user("user_1", &old_id).is_ok());

        let (attempt, ()) = router
            .reserve_connection("user_1", epoch, || Ok((old_id.clone(), ())))
            .unwrap();
        assert!(router.finish_failed_attempt(
            &attempt,
            SshHostState::RunnerIdentityChanged,
            "Verified different runner.".into(),
        ));
        retire_replaced_host(&router, "user_1", epoch, &mut input)
            .await
            .unwrap();
        assert!(input.host_id.is_none());
        assert_eq!(
            router
                .catalog()
                .get_for_user("user_1", &old_id)
                .unwrap_err()
                .code,
            "host_not_found"
        );

        let endpoint = validate_endpoint_fields(
            &input.hostname,
            &input.username,
            input.port,
            input.auth_method,
            None,
        )
        .unwrap();
        let (_, replacement) = router
            .catalog()
            .upsert_for_connect("user_1", &input, &endpoint, 2)
            .unwrap();
        assert_ne!(replacement.id, old_id);
    }
}

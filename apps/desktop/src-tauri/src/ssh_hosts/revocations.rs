//! Durable, account-scoped SSH host revocation before catalog removal.

use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;

use exec_domain::reliability::ServiceError;
use serde::{Deserialize, Serialize};

use super::router::SshHostRouter;
use super::types::SshHostState;

const REVOKE_DEADLINE: Duration = Duration::from_secs(5);
const SWEEP_DEADLINE: Duration = Duration::from_secs(20);

#[derive(Serialize)]
struct RevokeRequest {
    reason: &'static str,
}

#[derive(Deserialize)]
struct RevokeReply {
    revoked: bool,
}

pub(super) fn revocation_pending() -> ServiceError {
    ServiceError::new(
        "host_revocation_pending",
        "This SSH host is waiting for revocation.",
        true,
    )
}

async fn revoke_enrollment(
    router: &SshHostRouter,
    epoch: u64,
    enrollment_id: &str,
) -> Result<(), ServiceError> {
    let path = ["v1", "hosts", "enrollments", enrollment_id, "revoke"];
    let request = crate::cloud_api::Request::post(
        &path,
        RevokeRequest {
            reason: "host_removed",
        },
    )?;
    let result = tokio::time::timeout(
        REVOKE_DEADLINE,
        crate::cloud_api::send_scoped::<RevokeReply>(router.app(), epoch, request),
    )
    .await;
    match result {
        Ok(Ok(reply)) if reply.revoked => Ok(()),
        Ok(Err(error)) if error.code == "not_found" => Ok(()),
        Ok(Err(error)) => Err(error),
        _ => Err(revocation_pending()),
    }
}

pub(super) async fn revoke_host_confirmed(
    router: &Arc<SshHostRouter>,
    user_id: &str,
    epoch: u64,
    host_id: &str,
) -> Result<(), ServiceError> {
    revoke_host_with(router, user_id, epoch, host_id, |id| {
        let router = router.clone();
        async move { revoke_enrollment(&router, epoch, &id).await }
    })
    .await
}

async fn revoke_host_with<F, Fut>(
    router: &Arc<SshHostRouter>,
    user_id: &str,
    epoch: u64,
    host_id: &str,
    revoke: F,
) -> Result<(), ServiceError>
where
    F: FnOnce(String) -> Fut,
    Fut: std::future::Future<Output = Result<(), ServiceError>>,
{
    let enrollment = router.commit_for_account(user_id, epoch, || {
        let stored = router.catalog().get_for_user(user_id, host_id)?;
        let Some(enrollment) = stored.enrollment_id else {
            router.catalog().remove_for_user(user_id, host_id)?;
            router.remove_host_cleanup(user_id, host_id);
            return Ok(None);
        };
        if stored.revocation_pending_at_ms.is_none() {
            router.catalog().mark_revocation_pending(user_id, host_id)?;
            router.remove_host_cleanup(user_id, host_id);
        }
        Ok(Some(enrollment))
    })?;
    let Some(enrollment) = enrollment else {
        return Ok(());
    };
    revoke(enrollment.clone()).await.map_err(|error| {
        tracing::warn!(code = %error.code, "SSH host revocation remains pending");
        revocation_pending()
    })?;
    router.commit_for_account(user_id, epoch, || {
        match router.catalog().get_for_user(user_id, host_id) {
            Ok(stored)
                if stored.revocation_pending_at_ms.is_some()
                    && stored.enrollment_id.as_deref() == Some(enrollment.as_str()) =>
            {
                router.catalog().remove_for_user(user_id, host_id)?;
                router.remove_host_cleanup(user_id, host_id);
                Ok(())
            }
            Err(error) if error.code == "host_not_found" => Ok(()),
            _ => Err(revocation_pending()),
        }
    })
}

pub(super) fn forget_local(
    router: &Arc<SshHostRouter>,
    user_id: &str,
    epoch: u64,
    host_id: &str,
) -> Result<(), ServiceError> {
    router.commit_for_account(user_id, epoch, || {
        if matches!(
            router.live_slot_for(user_id, host_id, epoch),
            Some((SshHostState::Connected, _, _))
        ) {
            return Err(ServiceError::new(
                "host_online",
                "Disconnect this host before forgetting it locally.",
                false,
            ));
        }
        router.catalog().remove_for_user(user_id, host_id)?;
        router.remove_host_cleanup(user_id, host_id);
        Ok(())
    })
}

pub(super) fn schedule_revocations(router: &Arc<SshHostRouter>, user_id: String, epoch: u64) {
    let Ok((_, hosts)) = router.catalog().list_for_user(&user_id) else {
        return;
    };
    let pending: Vec<_> = hosts
        .into_iter()
        .filter(|host| host.revocation_pending_at_ms.is_some())
        .map(|host| host.id)
        .collect();
    if pending.is_empty()
        || router
            .catalog()
            .revocation_sweep
            .swap(true, Ordering::AcqRel)
    {
        return;
    }
    let router = router.clone();
    tauri::async_runtime::spawn(async move {
        let _ = tokio::time::timeout(SWEEP_DEADLINE, async {
            for host_id in pending {
                if router
                    .commit_for_account(&user_id, epoch, || Ok(()))
                    .is_err()
                {
                    break;
                }
                let _ = revoke_host_confirmed(&router, &user_id, epoch, &host_id).await;
            }
        })
        .await;
        router
            .catalog()
            .revocation_sweep
            .store(false, Ordering::Release);
    });
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;
    use crate::ssh_hosts::catalog::SshHostCatalog;
    use crate::ssh_hosts::tests_aggregate::{attach_fake_host, signed_in_auth, spawn_fake_daemon};
    use serde_json::json;
    use tempfile::TempDir;

    #[tokio::test]
    async fn failed_revoke_keeps_a_durable_dormant_host_until_cloud_confirms() {
        let root = TempDir::new().unwrap();
        let home = root.path().join("home");
        let data = root.path().join("data");
        fs::create_dir(&home).unwrap();
        let catalog = Arc::new(SshHostCatalog::open(&data, &home).unwrap());
        let (local, _local_socket) = spawn_fake_daemon("local");
        let (remote, _remote_socket) = spawn_fake_daemon("revocation-fixture");
        let router = SshHostRouter::new_for_test(signed_in_auth("user_1"), catalog, local);
        let host = attach_fake_host(&router, 22, remote);
        router
            .catalog()
            .mutate_for_user("user_1", &host.id, None, |stored| {
                stored.enrollment_id = Some("enr-fixture".into());
                Ok(())
            })
            .unwrap();
        let (_, _, epoch) = router.require_signed_in().unwrap();

        let failure = revoke_host_with(&router, "user_1", epoch, &host.id, |enrollment| {
            let root = &data;
            let home = &home;
            let id = &host.id;
            let router = &router;
            async move {
                assert_eq!(enrollment, "enr-fixture");
                let durable = SshHostCatalog::open(root, home).unwrap();
                assert!(durable
                    .get_for_user("user_1", id)
                    .unwrap()
                    .revocation_pending_at_ms
                    .is_some());
                assert_eq!(
                    router
                        .route_unary(Some(id), "read_file", json!({}))
                        .unwrap_err()
                        .code,
                    "host_revocation_pending"
                );
                Err(ServiceError::new(
                    "unavailable",
                    "Cloud fixture offline.",
                    true,
                ))
            }
        })
        .await
        .unwrap_err();
        assert_eq!(failure.code, "host_revocation_pending");
        assert_eq!(
            router.snapshot_for_epoch("user_1", epoch).unwrap().hosts[0].state,
            SshHostState::Revoking
        );

        revoke_host_with(&router, "user_1", epoch, &host.id, |_| async { Ok(()) })
            .await
            .unwrap();
        assert!(router
            .snapshot_for_epoch("user_1", epoch)
            .unwrap()
            .hosts
            .is_empty());
    }
}

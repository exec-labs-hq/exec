//! Keep a run's inference endpoint and renewable credential under one issuer identity.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use exec_domain::harness_host::runtime::HarnessSecrets;

use super::proxy::UpstreamCredentialSource;
use crate::runner::PersistedEnrollment;

struct EnrollmentPin {
    enrollment_id: String,
    enrollment_generation: u64,
    api_base_url: String,
}

pub(super) struct HostCredentialBridge {
    user_id: String,
    secrets: Arc<dyn HarnessSecrets>,
    data_root: PathBuf,
    deadline_at_ms: i64,
    enrollment: Option<EnrollmentPin>,
}

impl HostCredentialBridge {
    pub(super) fn new(
        user_id: &str,
        secrets: Arc<dyn HarnessSecrets>,
        data_root: &Path,
        deadline_at_ms: i64,
        now_ms: i64,
    ) -> Self {
        let enrollment = PersistedEnrollment::load(data_root)
            .ok()
            .flatten()
            .filter(|entry| entry.user_id == user_id && usable_lease(entry, now_ms))
            .map(|entry| EnrollmentPin {
                enrollment_id: entry.enrollment_id,
                enrollment_generation: entry.enrollment_generation,
                api_base_url: entry.api_base_url,
            });
        Self {
            user_id: user_id.to_owned(),
            secrets,
            data_root: data_root.to_owned(),
            deadline_at_ms,
            enrollment,
        }
    }

    pub(super) fn cloud_api_upstream(&self) -> Option<String> {
        self.enrollment
            .as_ref()
            .map(|entry| entry.api_base_url.clone())
    }

    fn runner_lease_at(&self, now_ms: i64) -> Option<String> {
        let pin = self.enrollment.as_ref()?;
        if now_ms >= self.deadline_at_ms {
            return None;
        }
        let latest = PersistedEnrollment::load(&self.data_root).ok().flatten()?;
        (latest.user_id == self.user_id
            && latest.enrollment_id == pin.enrollment_id
            && latest.enrollment_generation == pin.enrollment_generation
            && latest.api_base_url == pin.api_base_url
            && usable_lease(&latest, now_ms))
        .then_some(latest.lease_token)
    }
}

impl UpstreamCredentialSource for HostCredentialBridge {
    fn provider_key(&self, harness_id: &str) -> Option<String> {
        self.secrets
            .harness_api_key(&self.user_id, harness_id)
            .ok()
            .flatten()
    }

    fn runner_lease_bearer(&self) -> Option<String> {
        self.runner_lease_at(chrono::Utc::now().timestamp_millis())
    }
}

fn usable_lease(entry: &PersistedEnrollment, now_ms: i64) -> bool {
    !entry.revoked && entry.lease_expires_at_ms > now_ms && !entry.lease_token.trim().is_empty()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::DirBuilderExt;

    fn write_record(root: &Path, record: &PersistedEnrollment) {
        let dir = root.join("runner");
        std::fs::DirBuilder::new()
            .mode(0o700)
            .recursive(true)
            .create(&dir)
            .unwrap();
        crate::secrets_file::write_private_atomic(
            &dir,
            &dir.join("enrollment.json"),
            &serde_json::to_vec(record).unwrap(),
        )
        .unwrap();
    }

    #[test]
    fn only_the_pinned_issuer_can_refresh_the_runs_lease() {
        let root = tempfile::tempdir().unwrap();
        let mut record = PersistedEnrollment {
            user_id: "run-owner".to_owned(),
            enrollment_id: "initial-enrollment".to_owned(),
            enrollment_generation: 4,
            host_id: None,
            organization_id: None,
            identity_generation: 2,
            api_base_url: "https://initial.example.test".to_owned(),
            lease_token: "fixture-initial".to_owned(),
            lease_expires_at_ms: 1_000,
            revoked: false,
        };
        write_record(root.path(), &record);
        let secrets = Arc::new(crate::capabilities::QaHarnessSecrets);
        let unrelated =
            HostCredentialBridge::new("other-owner", secrets.clone(), root.path(), 500, 100);
        let pinned = HostCredentialBridge::new("run-owner", secrets, root.path(), 500, 100);
        assert!(unrelated.cloud_api_upstream().is_none());
        assert!(unrelated.runner_lease_at(100).is_none());
        assert_eq!(
            pinned.cloud_api_upstream().as_deref(),
            Some("https://initial.example.test")
        );
        assert_eq!(
            pinned.runner_lease_at(100).as_deref(),
            Some("fixture-initial")
        );

        record.lease_token = "fixture-renewal".to_owned();
        write_record(root.path(), &record);
        assert_eq!(
            pinned.runner_lease_at(200).as_deref(),
            Some("fixture-renewal")
        );
        assert!(pinned.runner_lease_at(500).is_none());
        for changed in [
            PersistedEnrollment {
                user_id: "other-owner".to_owned(),
                ..record.clone()
            },
            PersistedEnrollment {
                enrollment_id: "new-enrollment".to_owned(),
                ..record.clone()
            },
            PersistedEnrollment {
                enrollment_generation: 5,
                ..record.clone()
            },
            PersistedEnrollment {
                api_base_url: "https://new.example.test".to_owned(),
                ..record.clone()
            },
            PersistedEnrollment {
                revoked: true,
                ..record.clone()
            },
            PersistedEnrollment {
                lease_expires_at_ms: 199,
                ..record.clone()
            },
        ] {
            write_record(root.path(), &changed);
            assert!(pinned.runner_lease_at(200).is_none());
        }
        assert_eq!(
            pinned.cloud_api_upstream().as_deref(),
            Some("https://initial.example.test")
        );
    }
}

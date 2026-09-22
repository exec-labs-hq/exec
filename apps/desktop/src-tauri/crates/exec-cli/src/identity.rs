use std::path::PathBuf;

use zeroize::Zeroizing;

use crate::delegation_crypto::{derive_signing_key, SecretBytes};

const MAX_CAPABILITY_BYTES: usize = 8 * 1024;
const MAX_PATH_BYTES: usize = 4 * 1024;
const MAX_IDENTITY_BYTES: usize = 512;
/// The only worker identity `execctl` accepts. The opaque capability is never
/// parsed, printed, or persisted by the CLI. A complete file identity selects
/// file transport; its absence preserves the established socket transport.
pub struct DelegatedIdentity {
    pub socket_path: PathBuf,
    pub capability: Zeroizing<String>,
    pub run_dir: Option<PathBuf>,
    pub run_id: Option<String>,
    pub worker_id: Option<String>,
    pub generation: Option<u64>,
    pub signing_key: Option<SecretBytes>,
}

impl DelegatedIdentity {
    pub fn from_environment() -> Result<Self, String> {
        let endpoint = environment("EXEC_DAEMON_ENDPOINT")?.or_else(default_endpoint);
        let capability = environment("EXEC_DELEGATION_CAP")?.or_else(|| {
            let socket_path = PathBuf::from(endpoint.as_deref()?);
            let cap_path = socket_path.with_file_name("execd.cap");
            std::fs::read_to_string(cap_path)
                .ok()
                .map(|value| value.trim().to_owned())
        });
        Self::from_values(
            endpoint,
            capability,
            environment("EXEC_RUN_DIR")?,
            environment("EXEC_RUN_ID")?,
            environment("EXEC_WORKER_ID")?,
            environment("EXEC_WORKER_GENERATION")?,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn from_values(
        endpoint: Option<String>,
        capability: Option<String>,
        run_dir: Option<String>,
        run_id: Option<String>,
        worker_id: Option<String>,
        generation: Option<String>,
    ) -> Result<Self, String> {
        let socket_path = absolute_path(endpoint, MAX_PATH_BYTES, "daemon endpoint")?;
        let capability = bounded_text(capability, MAX_CAPABILITY_BYTES, "delegation capability")?;
        let (run_dir, run_id, worker_id, generation, signing_key) =
            match (run_dir, run_id, worker_id, generation) {
                (None, None, None, None) => (None, None, None, None, None),
                (Some(run_dir), Some(run_id), Some(worker_id), Some(generation)) => {
                    let run_dir = absolute_path(Some(run_dir), MAX_PATH_BYTES, "run directory")?;
                    let run_id = bounded_text(Some(run_id), MAX_IDENTITY_BYTES, "run id")?;
                    let worker_id = bounded_text(Some(worker_id), MAX_IDENTITY_BYTES, "worker id")?;
                    let generation = generation
                        .parse::<u64>()
                        .ok()
                        .filter(|generation| *generation > 0)
                        .ok_or_else(|| "this worker has an invalid generation".to_owned())?;
                    let signing_key =
                        derive_signing_key(&capability, &run_id, &worker_id, generation);
                    (
                        Some(run_dir),
                        Some(run_id),
                        Some(worker_id),
                        Some(generation),
                        Some(signing_key),
                    )
                }
                _ => return Err("this worker has an incomplete file-control identity".to_owned()),
            };
        Ok(Self {
            socket_path,
            capability: Zeroizing::new(capability),
            run_dir,
            run_id,
            worker_id,
            generation,
            signing_key,
        })
    }

    pub fn uses_file_transport(&self) -> bool {
        self.run_dir.is_some()
    }

    pub fn capability(&self) -> &str {
        self.capability.as_str()
    }
}

fn environment(name: &str) -> Result<Option<String>, String> {
    match std::env::var(name) {
        Ok(value) => Ok(Some(value)),
        Err(std::env::VarError::NotPresent) => Ok(None),
        Err(std::env::VarError::NotUnicode(_)) => Err(format!("{name} is not valid text")),
    }
}

fn absolute_path(value: Option<String>, limit: usize, label: &str) -> Result<PathBuf, String> {
    let value = bounded_text(value, limit, label)?;
    let path = PathBuf::from(value);
    path.is_absolute()
        .then_some(path)
        .ok_or_else(|| format!("this worker has an invalid {label}"))
}

fn bounded_text(value: Option<String>, limit: usize, label: &str) -> Result<String, String> {
    value
        .filter(|value| !value.is_empty() && value.len() <= limit && !value.contains('\0'))
        .ok_or_else(|| format!("this worker has no {label}"))
}

fn default_endpoint() -> Option<String> {
    #[cfg(target_os = "macos")]
    let base = std::env::var("HOME")
        .ok()
        .map(|h| PathBuf::from(h).join("Library/Application Support/com.exec.app/execd.sock"));
    #[cfg(not(target_os = "macos"))]
    let base = std::env::var("XDG_DATA_HOME")
        .ok()
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var("HOME")
                .ok()
                .map(|h| PathBuf::from(h).join(".local/share"))
        })
        .map(|p| p.join("com.exec.app/execd.sock"));

    base.filter(|path| path.exists())
        .map(|path| path.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use base64::Engine;

    use super::DelegatedIdentity;
    use crate::delegation_crypto::{derive_signing_key, hmac_sha256};

    #[test]
    fn requires_a_bounded_absolute_endpoint_and_capability() {
        assert!(DelegatedIdentity::from_values(
            Some("relative.sock".into()),
            Some("cap".into()),
            None,
            None,
            None,
            None,
        )
        .is_err());
        assert!(DelegatedIdentity::from_values(
            Some("/tmp/execd.sock".into()),
            None,
            None,
            None,
            None,
            None,
        )
        .is_err());
    }

    #[test]
    fn requires_all_file_identity_fields_together() {
        assert!(DelegatedIdentity::from_values(
            Some("/tmp/execd.sock".into()),
            Some("cap".into()),
            Some("/tmp/run".into()),
            None,
            None,
            None,
        )
        .is_err());
    }

    #[test]
    fn selects_file_transport_only_for_a_complete_file_identity() {
        let socket_only = DelegatedIdentity::from_values(
            Some("/tmp/execd.sock".into()),
            Some("cap".into()),
            None,
            None,
            None,
            None,
        )
        .expect("socket identity");
        assert!(!socket_only.uses_file_transport());
        assert!(socket_only.signing_key.is_none());

        let file_identity = DelegatedIdentity::from_values(
            Some("/tmp/execd.sock".into()),
            Some("cap".into()),
            Some("/tmp/run/workers/worker-1".into()),
            Some("run-1".into()),
            Some("worker-1".into()),
            Some("1".into()),
        )
        .expect("file identity");
        assert!(file_identity.uses_file_transport());
        assert!(file_identity.signing_key.is_some());
    }

    #[test]
    fn derives_a_stable_worker_bound_signing_key() {
        let key = derive_signing_key("capability", "run-1", "worker-1", 2);
        assert_eq!(
            base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(key.as_ref()),
            "AFIEYhQS86jCBjMJfFirXRILfYJsElbO72jrdTMMh5o"
        );
        assert_ne!(
            key.as_ref(),
            derive_signing_key("capability", "run-1", "worker-2", 2).as_ref()
        );
    }

    #[test]
    fn hmac_accepts_a_capability_longer_than_one_block() {
        assert_eq!(
            hmac_sha256(&[7; 65], b"message"),
            hmac_sha256(&[7; 65], b"message")
        );
    }
}

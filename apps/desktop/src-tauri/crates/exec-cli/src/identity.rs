use std::path::PathBuf;

/// The only worker identity `execctl` accepts. The opaque capability is passed
/// unchanged to execd; it is never parsed, printed, or persisted by the CLI.
pub struct DelegatedIdentity {
    pub socket_path: PathBuf,
    pub capability: String,
}

impl DelegatedIdentity {
    pub fn from_environment() -> Result<Self, String> {
        Self::from_values(
            std::env::var("EXEC_DAEMON_ENDPOINT").ok(),
            std::env::var("EXEC_DELEGATION_CAP").ok(),
        )
    }

    fn from_values(endpoint: Option<String>, capability: Option<String>) -> Result<Self, String> {
        let endpoint = endpoint
            .filter(|value| !value.is_empty() && value.len() <= 4096 && !value.contains('\0'))
            .ok_or_else(|| "this worker has no daemon endpoint".to_owned())?;
        let socket_path = PathBuf::from(endpoint);
        if !socket_path.is_absolute() {
            return Err("this worker has an invalid daemon endpoint".to_owned());
        }
        let capability = capability
            .filter(|value| !value.is_empty() && value.len() <= 8192 && !value.contains('\0'))
            .ok_or_else(|| "this worker has no delegation capability".to_owned())?;
        Ok(Self {
            socket_path,
            capability,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::DelegatedIdentity;

    #[test]
    fn requires_a_bounded_absolute_endpoint_and_capability() {
        assert!(
            DelegatedIdentity::from_values(Some("relative.sock".into()), Some("cap".into()))
                .is_err()
        );
        assert!(DelegatedIdentity::from_values(Some("/tmp/execd.sock".into()), None).is_err());
        assert!(
            DelegatedIdentity::from_values(Some("/tmp/execd.sock".into()), Some("cap".into()))
                .is_ok()
        );
    }
}

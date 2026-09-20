use std::path::PathBuf;

/// The only worker identity `execctl` accepts. The opaque capability is passed
/// unchanged to execd; it is never parsed, printed, or persisted by the CLI.
pub struct DelegatedIdentity {
    pub socket_path: PathBuf,
    pub capability: String,
}

impl DelegatedIdentity {
    pub fn from_environment() -> Result<Self, String> {
        let endpoint = std::env::var("EXEC_DAEMON_ENDPOINT")
            .ok()
            .or_else(default_endpoint);
        let capability = std::env::var("EXEC_DELEGATION_CAP").ok().or_else(|| {
            let socket_path = PathBuf::from(endpoint.as_deref()?);
            let cap_path = socket_path.with_file_name("execd.cap");
            std::fs::read_to_string(cap_path)
                .ok()
                .map(|s| s.trim().to_owned())
        });
        Self::from_values(endpoint, capability)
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

    base.filter(|p| p.exists())
        .map(|p| p.to_string_lossy().into_owned())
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

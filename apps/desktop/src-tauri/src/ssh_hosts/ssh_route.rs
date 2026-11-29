//! One immutable effective OpenSSH route for probing and authenticating an SSH host.

use std::path::{Path, PathBuf};
use std::time::Duration;

use exec_domain::reliability::ServiceError;
use tempfile::TempDir;

use super::catalog::{validate_identity_file, StoredSshHost};
use super::endpoint::{validate_endpoint_fields, ValidatedEndpoint};
use super::ssh_config_policy::{invalid_config, quote_path, snapshot_config, UNSUPPORTED_PROXY};
use super::transport::{run_ssh_args, ssh_failed};
use super::types::SshAuthMethod;

pub(super) struct SshRoute {
    pub(super) endpoint: ValidatedEndpoint,
    destination: String,
    config: PathBuf,
    config_dir: Option<TempDir>,
    identity_file: Option<String>,
}

const CONFIG_TIMEOUT: Duration = Duration::from_secs(3);
const PROBE_TIMEOUT: Duration = Duration::from_secs(8);

impl SshRoute {
    pub(super) async fn resolve(
        endpoint: ValidatedEndpoint,
        auth_method: SshAuthMethod,
        identity_path: Option<&str>,
        home_root: &Path,
        known_hosts: &Path,
    ) -> Result<Self, ServiceError> {
        let mut route = Self::build(endpoint, auth_method, identity_path, home_root)?;
        if auth_method == SshAuthMethod::SshConfig {
            let policy = route
                .read_effective_config(known_hosts, &route.destination)
                .await?;
            ensure_supported_jumps(&route, known_hosts, &policy).await?;
            route.endpoint =
                parse_effective_endpoint(&policy, route.endpoint.ssh_config_alias.as_deref())?;
        }
        Ok(route)
    }

    pub(super) async fn from_stored(
        host: &StoredSshHost,
        home_root: &Path,
        known_hosts: &Path,
    ) -> Result<Self, ServiceError> {
        let endpoint = validate_endpoint_fields(
            &host.hostname,
            &host.username,
            host.port,
            host.auth_method,
            host.ssh_config_alias.as_deref(),
        )?;
        Self::resolve(
            endpoint,
            host.auth_method,
            host.identity_file.as_deref(),
            home_root,
            known_hosts,
        )
        .await
    }

    pub(super) fn build(
        mut endpoint: ValidatedEndpoint,
        auth_method: SshAuthMethod,
        identity_path: Option<&str>,
        home_root: &Path,
    ) -> Result<Self, ServiceError> {
        let identity_file = validate_identity_file(auth_method, identity_path, home_root)?;
        let (destination, config, config_dir) = if auth_method == SshAuthMethod::SshConfig {
            let alias = endpoint
                .ssh_config_alias
                .clone()
                .ok_or_else(invalid_config)?;
            let dir = tempfile::tempdir_in("/tmp").map_err(|_| invalid_config())?;
            let config = snapshot_config(home_root, dir.path())?;
            (alias, config, Some(dir))
        } else {
            endpoint.ssh_config_alias = None;
            (endpoint.hostname.clone(), PathBuf::from("/dev/null"), None)
        };
        Ok(Self {
            endpoint,
            destination,
            config,
            config_dir,
            identity_file,
        })
    }

    async fn read_effective_config(
        &self,
        known_hosts: &Path,
        destination: &str,
    ) -> Result<String, ServiceError> {
        let args = self.args_for(known_hosts, &["-G"], destination, &[])?;
        let (code, stdout) =
            run_ssh_args(args, None::<std::io::Cursor<&[u8]>>, CONFIG_TIMEOUT).await?;
        if code != 0 {
            return Err(invalid_config());
        }
        String::from_utf8(stdout).map_err(|_| invalid_config())
    }

    pub(super) fn live_args(
        &self,
        known_hosts: &Path,
        remote_args: &[&str],
    ) -> Result<Vec<String>, ServiceError> {
        self.args(
            known_hosts,
            &["-o", "StrictHostKeyChecking=yes"],
            remote_args,
        )
    }

    pub(super) fn probe_args(&self, capture_file: &Path) -> Result<Vec<String>, ServiceError> {
        self.args(
            capture_file,
            &[
                "-N",
                "-o",
                "StrictHostKeyChecking=accept-new",
                "-o",
                "HashKnownHosts=no",
                "-o",
                "PreferredAuthentications=none",
                "-o",
                "PubkeyAuthentication=no",
                "-o",
                "PasswordAuthentication=no",
                "-o",
                "KbdInteractiveAuthentication=no",
                "-o",
                "HostbasedAuthentication=no",
                "-o",
                "GSSAPIAuthentication=no",
            ],
            &[],
        )
    }

    pub(super) async fn capture_host_key(&self, capture_file: &Path) -> Result<(), ServiceError> {
        let args = self.probe_args(capture_file)?;
        // A successful KEX writes the key before authentication. Denied auth is normal.
        if let Err(error) = run_ssh_args(args, None::<std::io::Cursor<&[u8]>>, PROBE_TIMEOUT).await
        {
            tracing::debug!(target: "ssh-hosts", code = %error.code, "SSH key probe exited before authentication");
        }
        Ok(())
    }

    fn args(
        &self,
        known_hosts: &Path,
        action: &[&str],
        remote_args: &[&str],
    ) -> Result<Vec<String>, ServiceError> {
        self.args_for(known_hosts, action, &self.destination, remote_args)
    }

    fn args_for(
        &self,
        known_hosts: &Path,
        action: &[&str],
        destination: &str,
        remote_args: &[&str],
    ) -> Result<Vec<String>, ServiceError> {
        let config = self.config.to_str().ok_or_else(ssh_failed)?;
        let known_hosts = format!("UserKnownHostsFile={}", quote_path(known_hosts)?);
        let mut args: Vec<String> = [
            "-F",
            config,
            "-T",
            "-o",
            "BatchMode=yes",
            "-o",
            "ForwardAgent=no",
            "-o",
            "ClearAllForwardings=yes",
            "-o",
            "PermitLocalCommand=no",
            "-o",
            "ConnectTimeout=10",
            "-o",
            "ServerAliveInterval=15",
            "-o",
            "ServerAliveCountMax=2",
            "-o",
            "GlobalKnownHostsFile=/dev/null",
            "-o",
            "UpdateHostKeys=no",
            "-o",
            "CheckHostIP=no",
            "-o",
            &known_hosts,
        ]
        .into_iter()
        .map(str::to_owned)
        .collect();
        args.extend(action.iter().map(|arg| (*arg).to_owned()));
        // The isolated config resolves these for aliases. Explicit hosts never read ambient config.
        if self.config_dir.is_none() {
            args.extend([
                "-p".into(),
                self.endpoint.port.to_string(),
                "-l".into(),
                self.endpoint.username.clone(),
            ]);
        }
        if let Some(key_path) = &self.identity_file {
            args.extend([
                "-o".into(),
                "IdentitiesOnly=yes".into(),
                "-i".into(),
                key_path.clone(),
            ]);
        }
        args.extend(["--".to_owned(), destination.to_owned()]);
        args.extend(remote_args.iter().map(|arg| (*arg).to_owned()));
        Ok(args)
    }
}

async fn ensure_supported_jumps(
    route: &SshRoute,
    known_hosts: &Path,
    policy: &str,
) -> Result<(), ServiceError> {
    let Some(jumps) = config_field(policy, "proxyjump").filter(|value| *value != "none") else {
        return Ok(());
    };
    for jump in jumps.split(',') {
        let raw = jump.strip_prefix("ssh://").unwrap_or(jump);
        let host_port = raw.rsplit_once('@').map_or(raw, |(_, host)| host);
        let host = if let Some(bracketed) = host_port.strip_prefix('[') {
            bracketed
                .split_once(']')
                .map(|(host, _)| host)
                .ok_or_else(unsupported_proxy)?
        } else if host_port.matches(':').count() == 1 {
            host_port
                .split_once(':')
                .map_or(host_port, |(host, _)| host)
        } else {
            host_port
        };
        if host == UNSUPPORTED_PROXY || host == route.destination {
            return Err(unsupported_proxy());
        }
        // Nested aliases cannot introduce a second implicit route. Use one explicit
        // comma-separated ProxyJump chain instead so every hop is bounded and reviewed.
        let hop_policy = route.read_effective_config(known_hosts, host).await?;
        if config_field(&hop_policy, "proxyjump").is_some_and(|value| value != "none") {
            return Err(unsupported_proxy());
        }
    }
    Ok(())
}

fn config_field<'a>(policy: &'a str, name: &str) -> Option<&'a str> {
    policy
        .lines()
        .filter_map(|line| line.split_once(' '))
        .find_map(|(key, value)| (key == name).then_some(value))
}

fn parse_effective_endpoint(
    policy: &str,
    alias: Option<&str>,
) -> Result<ValidatedEndpoint, ServiceError> {
    let host = config_field(policy, "hostname").ok_or_else(invalid_config)?;
    let user = config_field(policy, "user").ok_or_else(invalid_config)?;
    let port = config_field(policy, "port")
        .and_then(|port| port.parse::<u16>().ok())
        .ok_or_else(invalid_config)?;
    validate_endpoint_fields(host, user, port, SshAuthMethod::SshConfig, alias)
}

fn unsupported_proxy() -> ServiceError {
    ServiceError::new(
        "unsupported_ssh_proxy",
        "Choose a supported ProxyJump route for this SSH host.",
        false,
    )
}

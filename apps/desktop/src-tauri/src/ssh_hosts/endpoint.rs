//! Strict SSH endpoint, username, hostname, port, and config-alias validation.
//!
//! Blocks leading `-` option injection (`-oProxyCommand=...`), control characters,
//! whitespace, and invalid ports before any OpenSSH helper is invoked.

use exec_domain::reliability::ServiceError;

use super::types::SshAuthMethod;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ValidatedEndpoint {
    pub hostname: String,
    pub username: String,
    pub port: u16,
    pub ssh_config_alias: Option<String>,
}

pub fn validate_endpoint_fields(
    hostname: &str,
    username: &str,
    port: u16,
    auth_method: SshAuthMethod,
    ssh_config_alias: Option<&str>,
) -> Result<ValidatedEndpoint, ServiceError> {
    if port == 0 {
        return Err(invalid_endpoint("Enter an SSH port between 1 and 65535."));
    }
    let (parsed_user, parsed_host, parsed_port) = split_compact_endpoint(hostname.trim(), port)?;
    let effective_user = if username.trim().is_empty() {
        parsed_user.unwrap_or_default()
    } else {
        username.trim().to_owned()
    };
    validate_username(&effective_user)?;
    validate_hostname(&parsed_host)?;

    let alias = match ssh_config_alias.map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw_alias) => {
            validate_alias(raw_alias)?;
            Some(raw_alias.to_owned())
        }
        None if auth_method == SshAuthMethod::SshConfig => {
            return Err(invalid_endpoint("Choose an SSH config alias."));
        }
        None => None,
    };

    Ok(ValidatedEndpoint {
        hostname: parsed_host,
        username: effective_user,
        port: parsed_port,
        ssh_config_alias: alias,
    })
}

fn split_compact_endpoint(
    raw_host: &str,
    fallback_port: u16,
) -> Result<(Option<String>, String, u16), ServiceError> {
    if raw_host.is_empty() || raw_host.starts_with('-') || raw_host.chars().any(char::is_control) {
        return Err(invalid_endpoint(
            "Enter a valid SSH host name or IP address.",
        ));
    }
    let (user_part, host_port) = match raw_host.rsplit_once('@') {
        Some((u, h)) if !u.is_empty() && !h.is_empty() => (Some(u.to_owned()), h),
        Some(_) => return Err(invalid_endpoint("Enter a valid user@host address.")),
        None => (None, raw_host),
    };
    if let Some(rest) = host_port.strip_prefix('[') {
        let Some((ipv6, tail)) = rest.split_once(']') else {
            return Err(invalid_endpoint("Close bracketed IPv6 address with ]."));
        };
        let port = if let Some(port_str) = tail.strip_prefix(':') {
            port_str
                .parse::<u16>()
                .ok()
                .filter(|p| *p > 0)
                .ok_or_else(|| invalid_endpoint("Enter a valid SSH port."))?
        } else if tail.is_empty() {
            fallback_port
        } else {
            return Err(invalid_endpoint("Enter a valid bracketed IPv6 address."));
        };
        return Ok((user_part, ipv6.to_owned(), port));
    }
    Ok((user_part, host_port.to_owned(), fallback_port))
}

pub fn validate_hostname(host: &str) -> Result<(), ServiceError> {
    if host.is_empty()
        || host.len() > 253
        || host.starts_with('-')
        || host
            .chars()
            .any(|c| !(c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':')))
    {
        return Err(invalid_endpoint(
            "Enter a valid SSH host name or IP address.",
        ));
    }
    Ok(())
}

pub fn validate_username(user: &str) -> Result<(), ServiceError> {
    if user.is_empty()
        || user.len() > 64
        || user.starts_with('-')
        || user
            .chars()
            .any(|c| !(c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_')))
    {
        return Err(invalid_endpoint("Enter a valid SSH username."));
    }
    Ok(())
}

pub fn validate_alias(alias: &str) -> Result<(), ServiceError> {
    if alias.is_empty()
        || alias.len() > 64
        || alias.starts_with('-')
        || alias
            .chars()
            .any(|c| !(c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_')))
    {
        return Err(invalid_endpoint("Choose a valid SSH config alias."));
    }
    Ok(())
}

fn invalid_endpoint(message: &'static str) -> ServiceError {
    ServiceError::new("invalid_ssh_endpoint", message, false)
}

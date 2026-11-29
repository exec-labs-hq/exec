//! Strict URL egress & SSRF validation for headless `browser_*` tools.

use std::io;
use std::net::{IpAddr, Ipv4Addr, ToSocketAddrs};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ValidatedUrl {
    pub raw: String,
    pub scheme: String,
    pub host: String,
    pub port: u16,
}

pub fn validate_browser_url(
    raw: &str,
    allowed_localhost_ports: &[u16],
) -> Result<ValidatedUrl, String> {
    validate_browser_url_with(raw, allowed_localhost_ports, &system_resolve)
}

fn system_resolve(host: &str, port: u16) -> io::Result<Vec<IpAddr>> {
    Ok((host, port)
        .to_socket_addrs()?
        .map(|sock| sock.ip())
        .collect())
}

/// Validates `raw`. A DNS failure or an empty answer is a refusal, never an allow.
pub fn validate_browser_url_with(
    raw: &str,
    allowed_localhost_ports: &[u16],
    resolve: &dyn Fn(&str, u16) -> io::Result<Vec<IpAddr>>,
) -> Result<ValidatedUrl, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > 4096
        || trimmed.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return Err("Provide a valid HTTP or HTTPS web address.".to_owned());
    }
    let Some((scheme_raw, rest)) = trimmed.split_once("://") else {
        return Err("Only http:// and https:// addresses are allowed.".to_owned());
    };
    let scheme = scheme_raw.to_ascii_lowercase();
    if !matches!(scheme.as_str(), "http" | "https") {
        return Err(format!("Scheme '{scheme}:' is not allowed in the browser."));
    }
    let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = &rest[..authority_end];
    if authority.is_empty() || authority.contains('@') || authority.contains('\\') {
        return Err("Web address authority is invalid or contains credentials.".to_owned());
    }

    let default_port = if scheme == "https" { 443 } else { 80 };
    let (host, port) = parse_host_port(authority, default_port)?;
    let lower_host = host.to_ascii_lowercase();
    let lower_host = lower_host.trim_end_matches('.').to_owned();
    if is_private_hostname(&lower_host) {
        return Err("Cloud metadata endpoints are blocked.".to_owned());
    }

    if is_localhost(&lower_host) {
        check_localhost_port(port, allowed_localhost_ports)?;
        return Ok(ValidatedUrl {
            raw: trimmed.to_owned(),
            scheme,
            host: lower_host,
            port,
        });
    }
    if let Some(ip) = parse_ip_or_obfuscated_v4(&lower_host) {
        check_ip_egress(ip, port, allowed_localhost_ports)?;
        return Ok(ValidatedUrl {
            raw: trimmed.to_owned(),
            scheme,
            host: lower_host,
            port,
        });
    }
    let addrs = resolve(&lower_host, port)
        .ok()
        .filter(|addrs| !addrs.is_empty())
        .ok_or_else(|| "The web address could not be resolved to a public host.".to_owned())?;
    for ip in addrs {
        check_ip_egress(ip, port, allowed_localhost_ports)?;
    }
    Ok(ValidatedUrl {
        raw: trimmed.to_owned(),
        scheme,
        host: lower_host,
        port,
    })
}

fn parse_host_port(authority: &str, default_port: u16) -> Result<(String, u16), String> {
    if let Some(after_bracket) = authority.strip_prefix('[') {
        let Some((ipv6, tail)) = after_bracket.split_once(']') else {
            return Err("Invalid IPv6 host.".to_owned());
        };
        let port = match tail.strip_prefix(':') {
            None if tail.is_empty() => default_port,
            Some(p) => p
                .parse::<u16>()
                .ok()
                .filter(|v| *v > 0)
                .ok_or("Invalid port.")?,
            _ => return Err("Invalid IPv6 authority.".to_owned()),
        };
        return Ok((ipv6.to_owned(), port));
    }
    if let Some((h, p)) = authority.rsplit_once(':') {
        if !h.is_empty() && !h.contains(':') {
            let port = p
                .parse::<u16>()
                .ok()
                .filter(|v| *v > 0)
                .ok_or("Invalid port.")?;
            return Ok((h.to_owned(), port));
        }
    }
    Ok((authority.to_owned(), default_port))
}

fn parse_ip_or_obfuscated_v4(host: &str) -> Option<IpAddr> {
    if let Ok(ip) = host.parse::<IpAddr>() {
        return Some(ip);
    }
    if let Some(hex) = host.strip_prefix("0x").or_else(|| host.strip_prefix("0X")) {
        if let Ok(val) = u32::from_str_radix(hex, 16) {
            return Some(IpAddr::V4(Ipv4Addr::from(val)));
        }
    }
    if host.bytes().all(|b| b.is_ascii_digit()) {
        if let Ok(val) = host.parse::<u32>() {
            return Some(IpAddr::V4(Ipv4Addr::from(val)));
        }
    }
    None
}

fn check_localhost_port(port: u16, allowed_ports: &[u16]) -> Result<(), String> {
    if port >= 1024 && port != 22 && allowed_ports.contains(&port) {
        Ok(())
    } else {
        Err(format!(
            "Localhost port {port} is not in this session's dev-server allowlist."
        ))
    }
}

pub(super) fn check_ip_egress(ip: IpAddr, port: u16, allowed_ports: &[u16]) -> Result<(), String> {
    match ip {
        IpAddr::V4(v4) => {
            if v4.is_loopback() {
                return check_localhost_port(port, allowed_ports);
            }
            let o = v4.octets();
            if v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || v4.is_multicast()
                || v4.is_private()
                || (o[0] == 100 && (o[1] & 0xc0) == 64)
                || (o[0] == 198 && (o[1] & 0xfe) == 18)
                || o[0] >= 240
                || o[0] == 0
                || o == [100, 100, 100, 200]
            {
                return Err(
                    "Navigation to metadata or link-local IPv4 addresses is blocked.".into(),
                );
            }
            Ok(())
        }
        IpAddr::V6(v6) => {
            if v6.is_loopback() {
                return check_localhost_port(port, allowed_ports);
            }
            let [first, second, ..] = v6.segments();
            // Permit native global-unicast only. Transition address families can
            // embed a different network destination from the one checked here.
            if first & 0xe000 != 0x2000 || first == 0x2002 || (first == 0x2001 && second < 0x0200) {
                return Err(
                    "Navigation to metadata or link-local IPv6 addresses is blocked.".into(),
                );
            }
            Ok(())
        }
    }
}

pub(super) fn is_localhost(host: &str) -> bool {
    host == "localhost" || host.ends_with(".localhost")
}

pub(super) fn is_private_hostname(host: &str) -> bool {
    matches!(host, "metadata" | "instance-data")
        || host.ends_with(".internal")
        || host.ends_with(".local")
}

/// Port of `raw` when it addresses this machine (`localhost` or a loopback IP), else `None`.
pub fn loopback_port(raw: &str) -> Option<u16> {
    let (scheme, rest) = raw.trim().split_once("://")?;
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let default_port = if scheme.eq_ignore_ascii_case("https") {
        443
    } else {
        80
    };
    let (host, port) = parse_host_port(&rest[..end], default_port).ok()?;
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    let loopback =
        is_localhost(&host) || parse_ip_or_obfuscated_v4(&host).is_some_and(|ip| ip.is_loopback());
    loopback.then_some(port)
}

#[cfg(test)]
mod resolver_tests;

//! TLS setup and loopback endpoint validation for M9 tests.

use std::net::SocketAddr;
use std::sync::Arc;

use rcgen::generate_simple_self_signed;
use rustls::pki_types::{PrivateKeyDer, PrivatePkcs8KeyDer};
use rustls::ServerConfig;

use super::RemoteTestEndpoint;

pub(super) fn tls_config(
) -> Result<(RemoteTestEndpoint, Arc<ServerConfig>), Box<dyn std::error::Error>> {
    let certified = generate_simple_self_signed(vec!["localhost".to_owned()])?;
    let certificate = certified.cert.der().clone();
    let key = PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(
        certified.signing_key.serialize_der(),
    ));
    // Test-only loopback endpoint with a self-signed cert: the ring provider's missing post-quantum groups (the rustls 0.23.48
    // deprecation) do not matter here, and aws-lc-rs would add a C build dependency to the tests.
    #[allow(deprecated)]
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let tls = ServerConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()?
        .with_no_client_auth()
        .with_single_cert(vec![certificate.clone()], key)?;
    Ok((
        RemoteTestEndpoint {
            url: "https://localhost:0".to_owned(),
            certificate_der: certificate.as_ref().to_vec(),
        },
        Arc::new(tls),
    ))
}

pub(crate) fn parse_loopback_url(url: &str) -> Result<SocketAddr, std::io::Error> {
    let Some(port) = url.strip_prefix("https://localhost:") else {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "remote test endpoint must be an https localhost URL",
        ));
    };
    if port.is_empty() || port.starts_with('0') && port != "0" {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "remote test endpoint has an invalid port",
        ));
    }
    let port = port.parse::<u16>().map_err(|_| {
        std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "remote test endpoint has an invalid port",
        )
    })?;
    Ok(SocketAddr::from(([127, 0, 0, 1], port)))
}

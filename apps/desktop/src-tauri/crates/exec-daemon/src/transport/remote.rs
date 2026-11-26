//! Non-shipping loopback TLS harness for M9 transport-parity tests.
//!
//! This is not a Remote Execution listener. It exists only behind the
//! non-default `remote-test-harness` feature, binds loopback, uses ephemeral
//! test credentials, pins its self-signed certificate, and is rejected by
//! release builds. No Clerk, desktop channel token, keychain value, repository
//! mount, or production endpoint enters this module.

#[cfg(not(debug_assertions))]
compile_error!("remote-test-harness must never be enabled in a release build");

#[path = "remote/auth.rs"]
mod auth;
#[path = "remote/listener.rs"]
mod listener;
#[path = "remote/tls.rs"]
mod tls;

use std::net::TcpListener;
use std::sync::Arc;
use std::thread;

use crate::boot::Daemon;
use crate::services::Services;
use crate::supervise::Shutdown;
use auth::RemoteTestAuthority;
use listener::serve_listener;
pub(crate) use tls::parse_loopback_url;
use tls::tls_config;

/// Pinned loopback endpoint for one ephemeral test listener.
#[derive(Clone)]
pub struct RemoteTestEndpoint {
    url: String,
    certificate_der: Vec<u8>,
}

impl RemoteTestEndpoint {
    pub fn url(&self) -> &str {
        &self.url
    }

    /// Creates an endpoint with a deliberately different pin for TLS refusal
    /// tests. This stays unavailable outside the test harness feature.
    pub fn with_pinned_certificate_for_test(&self, certificate_der: Vec<u8>) -> Self {
        Self {
            url: self.url.clone(),
            certificate_der,
        }
    }

    pub(crate) fn certificate_der(&self) -> &[u8] {
        &self.certificate_der
    }
}

/// Opaque loopback credentials. Deliberately no `Debug` implementation exists
/// so a failing test or a casual log cannot print its bearer.
#[derive(Clone)]
pub struct RemoteTestCredentials {
    endpoint: RemoteTestEndpoint,
    bearer: String,
}

impl RemoteTestCredentials {
    pub fn endpoint(&self) -> &RemoteTestEndpoint {
        &self.endpoint
    }

    pub(crate) fn bearer(&self) -> &str {
        &self.bearer
    }

    /// Replaces the opaque bearer only for an authentication refusal test.
    pub fn with_bearer_for_test(&self, bearer: String) -> Self {
        Self {
            endpoint: self.endpoint.clone(),
            bearer,
        }
    }

    /// Replaces the certificate pin only for a TLS refusal test.
    pub fn with_endpoint_for_test(&self, endpoint: RemoteTestEndpoint) -> Self {
        Self {
            endpoint,
            bearer: self.bearer.clone(),
        }
    }
}

/// Owns a real TLS listener and its daemon for a focused M9 test. Call
/// `shutdown` to drain the daemon and join its listener before test teardown.
pub struct RemoteTestHarness {
    authority: Arc<RemoteTestAuthority>,
    endpoint: RemoteTestEndpoint,
    services: Services,
    shutdown: Arc<Shutdown>,
    server: Option<thread::JoinHandle<()>>,
}

impl RemoteTestHarness {
    pub fn start(daemon: Daemon) -> Result<Self, Box<dyn std::error::Error>> {
        let (endpoint, tls) = tls_config()?;
        let address = parse_loopback_url(endpoint.url())?;
        let listener = TcpListener::bind(address)?;
        let address = listener.local_addr()?;
        let endpoint = RemoteTestEndpoint {
            url: format!("https://localhost:{}", address.port()),
            certificate_der: endpoint.certificate_der,
        };
        listener.set_nonblocking(true)?;

        let authority = RemoteTestAuthority::new();
        let services = daemon.services.clone();
        let shutdown = Shutdown::new();
        let listener_shutdown = shutdown.clone();
        let listener_authority = authority.clone();
        let server = thread::spawn(move || {
            if let Err(error) =
                serve_listener(daemon, listener, tls, listener_authority, listener_shutdown)
            {
                tracing::warn!(target: "execd", kind = ?error.kind(), "remote test listener ended");
            }
        });

        Ok(Self {
            authority,
            endpoint,
            services,
            shutdown,
            server: Some(server),
        })
    }

    pub fn credentials_for(&self, user_id: &str) -> RemoteTestCredentials {
        self.authority.issue(self.endpoint.clone(), user_id)
    }

    pub fn services(&self) -> &Services {
        &self.services
    }

    /// Publishes through the same owner-scoped sink that PTY output uses,
    /// without treating a test as permission to start a remote shell.
    pub fn publish_owner_event_for(
        &self,
        credentials: &RemoteTestCredentials,
        name: &str,
        payload: serde_json::Value,
    ) -> bool {
        let Some(identity) = self.authority.identity_for(credentials.bearer()) else {
            return false;
        };
        use exec_domain::event_sink::{EventScope, EventSink};
        use exec_domain::SubscriberId;
        self.services.events.publish(
            EventScope::Owner(SubscriberId::from_authorized_host_id(
                identity.subscriber_id,
            )),
            name,
            payload,
        );
        true
    }

    pub fn shutdown(mut self) {
        self.shutdown.request();
        if let Some(server) = self.server.take() {
            let _ = server.join();
        }
    }
}

impl Drop for RemoteTestHarness {
    fn drop(&mut self) {
        self.shutdown.request();
        if let Some(server) = self.server.take() {
            let _ = server.join();
        }
    }
}

//! TLS client and bounded reconnect pump for the M9 test harness.
//!
//! This module is feature-gated with the listener. It accepts only the
//! harness's loopback endpoint and certificate pin, never a production URL or
//! system trust store. Reconnect is explicit: no unary request is replayed
//! automatically, so a caller keeps ownership of its idempotency decision.

use std::io::BufReader;
use std::net::TcpStream;
use std::sync::mpsc::{self, Receiver, SyncSender, TrySendError};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use rustls::pki_types::{CertificateDer, ServerName};
use rustls::{ClientConfig, ClientConnection, RootCertStore, StreamOwned};
use serde::Serialize;

use crate::client::connect::{connect_authenticated, io_error, ConnectionOptions};
use crate::client::{DaemonClient, DaemonClientError, DaemonEvent, SharedReader, SharedWriter};
use crate::transport::remote::{parse_loopback_url, RemoteTestCredentials};

const MAX_RECONNECT_ATTEMPTS: usize = 3;
const MAX_PUMPED_EVENTS: usize = 512;
const RECONNECT_BACKOFF: [Duration; MAX_RECONNECT_ATTEMPTS] = [
    Duration::from_millis(10),
    Duration::from_millis(25),
    Duration::from_millis(50),
];

#[derive(Serialize)]
#[serde(tag = "t", rename_all = "snake_case")]
enum RemoteTestAuthFrame<'a> {
    RemoteTestAuth {
        bearer: &'a str,
        #[serde(skip_serializing_if = "Option::is_none")]
        capability: Option<&'a str>,
    },
}

/// Opens one authenticated, pinned TLS connection to the in-process M9 test
/// listener. It has the same `DaemonClient` call and subscribe API as local.
pub fn connect_remote_test(
    credentials: &RemoteTestCredentials,
) -> Result<DaemonClient, DaemonClientError> {
    connect_remote_authenticated(credentials, None)
}

/// The worker capability remains separate from the test bearer. The server
/// verifies both and rejects a capability whose principal does not match the
/// bearer-derived test principal.
pub fn connect_remote_delegated_test(
    credentials: &RemoteTestCredentials,
    capability: &str,
) -> Result<DaemonClient, DaemonClientError> {
    connect_remote_authenticated(credentials, Some(capability))
}

fn connect_remote_authenticated(
    credentials: &RemoteTestCredentials,
    capability: Option<&str>,
) -> Result<DaemonClient, DaemonClientError> {
    let address = parse_loopback_url(credentials.endpoint().url()).map_err(io_error)?;
    let stream = TcpStream::connect_timeout(&address, Duration::from_secs(3)).map_err(io_error)?;
    stream.set_nodelay(true).map_err(io_error)?;
    stream
        .set_read_timeout(Some(Duration::from_secs(3)))
        .map_err(io_error)?;
    stream
        .set_write_timeout(Some(Duration::from_secs(3)))
        .map_err(io_error)?;

    let connection = ClientConnection::new(
        Arc::new(client_config(credentials.endpoint().certificate_der())?),
        ServerName::try_from("localhost")
            .map_err(|error| DaemonClientError::transport(error.to_string()))?
            .to_owned(),
    )
    .map_err(|error| DaemonClientError::transport(error.to_string()))?;
    let shared = Arc::new(Mutex::new(BufReader::new(StreamOwned::new(
        connection, stream,
    ))));
    connect_authenticated(
        SharedReader::Remote(shared.clone()),
        SharedWriter::Remote(shared),
        RemoteTestAuthFrame::RemoteTestAuth {
            bearer: credentials.bearer(),
            capability,
        },
        ConnectionOptions {
            principal: None,
            session_epoch: 0,
            credential_responder: None,
            shell_effect_responder: None,
            tool_provider: None,
        },
        false,
    )
}

fn client_config(certificate: &[u8]) -> Result<ClientConfig, DaemonClientError> {
    let mut roots = RootCertStore::empty();
    roots
        .add(CertificateDer::from(certificate.to_vec()))
        .map_err(|error| DaemonClientError::transport(error.to_string()))?;
    ClientConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
        .with_safe_default_protocol_versions()
        .map_err(|error| DaemonClientError::transport(error.to_string()))
        .map(|config| config.with_root_certificates(roots).with_no_client_auth())
}

#[derive(Clone)]
struct Subscription {
    id: String,
}

/// A reconnect owner for a remote test session. It forwards events through a
/// bounded queue and remembers only the opaque cursor and attachment name.
/// A reconnection is deliberate and never replays a unary write on its own.
pub struct ReconnectingRemoteTestClient {
    credentials: RemoteTestCredentials,
    client: Mutex<Option<DaemonClient>>,
    subscription: Mutex<Option<Subscription>>,
    last_cursor: Arc<Mutex<Option<String>>>,
    events: Mutex<Option<Receiver<DaemonEvent>>>,
    events_tx: SyncSender<DaemonEvent>,
}

impl ReconnectingRemoteTestClient {
    pub fn connect(credentials: RemoteTestCredentials) -> Result<Self, DaemonClientError> {
        let (events_tx, events_rx) = mpsc::sync_channel(MAX_PUMPED_EVENTS);
        let client = connect_remote_test(&credentials)?;
        let result = Self {
            credentials,
            client: Mutex::new(Some(client)),
            subscription: Mutex::new(None),
            last_cursor: Arc::new(Mutex::new(None)),
            events: Mutex::new(Some(events_rx)),
            events_tx,
        };
        result.start_pump()?;
        Ok(result)
    }

    pub fn call(
        &self,
        operation: &str,
        payload: serde_json::Value,
        idempotency_key: &str,
        deadline_ms: i64,
    ) -> Result<serde_json::Value, DaemonClientError> {
        self.with_client(|client| client.call(operation, payload, idempotency_key, deadline_ms))
    }

    pub fn subscribe(&self, subscription_id: &str) -> Result<(), DaemonClientError> {
        let cursor = self
            .last_cursor
            .lock()
            .ok()
            .and_then(|cursor| cursor.clone());
        self.with_client(|client| client.subscribe_from(subscription_id, cursor.as_deref()))?;
        let mut subscription = self.subscription.lock().map_err(|_| {
            DaemonClientError::transport("the remote test subscription state is unavailable")
        })?;
        *subscription = Some(Subscription {
            id: subscription_id.to_owned(),
        });
        Ok(())
    }

    pub fn take_events(&self) -> Option<Receiver<DaemonEvent>> {
        self.events.lock().ok().and_then(|mut events| events.take())
    }

    /// Closes the active link so tests can exercise a real reconnect.
    pub fn disconnect(&self) {
        if let Ok(client) = self.client.lock() {
            if let Some(client) = client.as_ref() {
                client.close();
            }
        }
    }

    /// Reopens the pinned link up to a small fixed limit, then reattaches the
    /// same server-authorized owner stream. No request is retried here.
    pub fn reconnect(&self) -> Result<(), DaemonClientError> {
        let mut last_error = None;
        for delay in RECONNECT_BACKOFF {
            thread::sleep(delay);
            match connect_remote_test(&self.credentials) {
                Ok(client) => {
                    if let Ok(mut slot) = self.client.lock() {
                        *slot = Some(client);
                    } else {
                        return Err(DaemonClientError::transport(
                            "the remote test client state is unavailable",
                        ));
                    }
                    self.start_pump()?;
                    if let Some(subscription) = self
                        .subscription
                        .lock()
                        .ok()
                        .and_then(|state| state.clone())
                    {
                        let cursor = self
                            .last_cursor
                            .lock()
                            .ok()
                            .and_then(|cursor| cursor.clone());
                        self.with_client(|client| {
                            client.resume_from(&subscription.id, cursor.as_deref())
                        })?;
                    }
                    return Ok(());
                }
                Err(error) => last_error = Some(error),
            }
        }
        Err(last_error.unwrap_or_else(|| {
            DaemonClientError::transport("the remote test connection could not be restored")
        }))
    }

    fn with_client<T>(
        &self,
        operation: impl FnOnce(&DaemonClient) -> Result<T, DaemonClientError>,
    ) -> Result<T, DaemonClientError> {
        let client = self.client.lock().map_err(|_| {
            DaemonClientError::transport("the remote test client state is unavailable")
        })?;
        client
            .as_ref()
            .ok_or_else(|| DaemonClientError::transport("the remote test link is closed"))
            .and_then(operation)
    }

    fn start_pump(&self) -> Result<(), DaemonClientError> {
        let source = self.with_client(|client| {
            client.take_events().ok_or_else(|| {
                DaemonClientError::transport("the remote test event stream is already attached")
            })
        })?;
        let events = self.events_tx.clone();
        let last_cursor = self.last_cursor.clone();
        thread::spawn(move || {
            while let Ok(event) = source.recv() {
                if let Ok(mut cursor) = last_cursor.lock() {
                    *cursor = (!event.cursor.is_empty()).then(|| event.cursor.clone());
                }
                match events.try_send(event) {
                    Ok(()) | Err(TrySendError::Full(_)) => {}
                    Err(TrySendError::Disconnected(_)) => return,
                }
            }
        });
        Ok(())
    }
}

//! Test-only bearer issuance and connection authentication.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

use exec_domain::VerifiedPrincipal;
use serde::Deserialize;

use super::{RemoteTestCredentials, RemoteTestEndpoint};
use crate::services::Services;
use crate::transport::connection::{
    AuthenticatedConnection, ConnectionAccess, ConnectionIo, PrincipalSource,
};
use crate::transport::random_connection_id;
use crate::wire::ServerTransportFrame;

const MAX_TEST_CREDENTIALS: usize = 8;
const MAX_BEARER_BYTES: usize = 512;

#[derive(Clone)]
pub(super) struct RemoteIdentity {
    pub(super) principal: VerifiedPrincipal,
    pub(super) subscriber_id: String,
}

struct CredentialRecord {
    bearer: String,
    identity: RemoteIdentity,
}

pub(super) struct RemoteTestAuthority {
    records: Mutex<VecDeque<CredentialRecord>>,
}

impl RemoteTestAuthority {
    pub(super) fn new() -> Arc<Self> {
        Arc::new(Self {
            records: Mutex::new(VecDeque::new()),
        })
    }

    pub(super) fn issue(
        &self,
        endpoint: RemoteTestEndpoint,
        user_id: &str,
    ) -> RemoteTestCredentials {
        assert!(!user_id.trim().is_empty() && user_id.len() <= 256);
        let bearer = random_secret();
        let identity = RemoteIdentity {
            principal: VerifiedPrincipal {
                user_id: user_id.to_owned(),
                organization_id: None,
                organization_role: None,
            },
            // This server-only value is the owner scope that survives a
            // reconnect for the same bearer. It is neither caller-supplied
            // nor emitted on the protocol wire.
            subscriber_id: format!("remote-test-{}", random_secret()),
        };
        let mut records = self.records.lock().expect("test authority lock");
        if records.len() == MAX_TEST_CREDENTIALS {
            records.pop_front();
        }
        records.push_back(CredentialRecord {
            bearer: bearer.clone(),
            identity,
        });
        RemoteTestCredentials { endpoint, bearer }
    }

    pub(super) fn verify(&self, bearer: &str) -> Option<RemoteIdentity> {
        if bearer.is_empty() || bearer.len() > MAX_BEARER_BYTES {
            return None;
        }
        let records = self.records.lock().ok()?;
        records
            .iter()
            .find(|record| constant_time_equal(record.bearer.as_bytes(), bearer.as_bytes()))
            .map(|record| record.identity.clone())
    }

    pub(super) fn identity_for(&self, bearer: &str) -> Option<RemoteIdentity> {
        self.verify(bearer)
    }
}

#[derive(Deserialize)]
#[serde(tag = "t", rename_all = "snake_case", deny_unknown_fields)]
enum RemoteTestAuthFrame {
    RemoteTestAuth {
        bearer: String,
        #[serde(default)]
        capability: Option<String>,
    },
}

pub(super) fn authenticate<I: ConnectionIo>(
    io: &mut I,
    authority: &RemoteTestAuthority,
    services: &Services,
) -> std::io::Result<Option<AuthenticatedConnection>> {
    let Some(frame) = io.read_value()? else {
        return Ok(None);
    };
    let Ok(RemoteTestAuthFrame::RemoteTestAuth { bearer, capability }) =
        serde_json::from_value(frame)
    else {
        return reject(io);
    };
    let Some(identity) = authority.verify(&bearer) else {
        return reject(io);
    };
    let access = match capability {
        Some(capability) => match services
            .delegations
            .authenticate(&capability, services.now_ms())
        {
            Some(actor) if actor.principal == identity.principal => {
                ConnectionAccess::Delegated(Box::new(actor))
            }
            _ => return reject(io),
        },
        None => ConnectionAccess::Shell,
    };
    Ok(Some(AuthenticatedConnection {
        connection_id: random_connection_id(),
        access,
        principal: PrincipalSource::Authenticated(identity.principal),
        initial_local_principal: None,
        session_epoch: 0,
        subscriber_id: identity.subscriber_id,
        supports_native_session: false,
        remote_test: true,
    }))
}

fn reject<I: ConnectionIo>(io: &mut I) -> std::io::Result<Option<AuthenticatedConnection>> {
    let error = crate::protocol_io::service_error_to_terminal(
        &exec_domain::reliability::ServiceError::new(
            "unauthorized",
            "The remote test credential was missing or invalid.",
            false,
        ),
    );
    let frame = serde_json::to_value(ServerTransportFrame::AuthRejected { error })
        .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidData, error))?;
    io.write_value(&frame)?;
    Ok(None)
}

fn random_secret() -> String {
    use std::fmt::Write;

    let mut bytes = [0_u8; 32];
    std::fs::File::open("/dev/urandom")
        .and_then(|mut source| std::io::Read::read_exact(&mut source, &mut bytes))
        .expect("system random source is available for a test credential");
    bytes
        .iter()
        .fold(String::with_capacity(64), |mut output, byte| {
            let _ = write!(&mut output, "{byte:02x}");
            output
        })
}

fn constant_time_equal(left: &[u8], right: &[u8]) -> bool {
    if left.len() != right.len() {
        return false;
    }
    left.iter()
        .zip(right)
        .fold(0_u8, |difference, (left, right)| {
            difference | (left ^ right)
        })
        == 0
}

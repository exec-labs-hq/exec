//! User-added servers stay in the credential store; public records contain key names only.
use super::HarnessSecrets;
use crate::reliability::ServiceError;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::sync::{Mutex, MutexGuard, PoisonError};
mod errors;
#[cfg(test)]
mod hardening_tests;
#[cfg(test)]
mod tests;
mod validation;

pub use errors::unavailable;
use errors::{conflict, corrupt, invalid};

const MAX_BYTES: usize = 65_536;
static MUTATION: Mutex<()> = Mutex::new(());

/// Writers queue behind each other, so a second save waits for the first and then fails its
/// own revision check. A refused lock would report a conflict that never happened. The wait
/// is bounded by the credential store's own deadline. The guard protects no data, so a panic
/// in an earlier writer leaves nothing to recover.
fn serialized() -> MutexGuard<'static, ()> {
    MUTATION.lock().unwrap_or_else(PoisonError::into_inner)
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Registry {
    revision: u64,
    servers: Vec<Server>,
}
/// The stored shape before entries are checked one by one.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct StoredRegistry {
    revision: u64,
    servers: Vec<serde_json::Value>,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Server {
    id: String,
    name: String,
    harness_id: String,
    enabled: bool,
    #[serde(rename = "type")]
    kind: String,
    command: Option<String>,
    args: Vec<String>,
    url: Option<String>,
    env: BTreeMap<String, String>,
    headers: BTreeMap<String, String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Upsert {
    pub expected_revision: u64,
    pub id: Option<String>,
    name: String,
    harness_id: String,
    enabled: bool,
    #[serde(rename = "type")]
    kind: String,
    command: Option<String>,
    #[serde(default)]
    args: Vec<String>,
    url: Option<String>,
    env: Option<BTreeMap<String, String>>,
    headers: Option<BTreeMap<String, String>>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicRegistry {
    revision: u64,
    servers: Vec<PublicServer>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PublicServer {
    id: String,
    name: String,
    harness_id: String,
    enabled: bool,
    #[serde(rename = "type")]
    kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    command: Option<String>,
    args: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    url: Option<String>,
    env_keys: Vec<String>,
    header_keys: Vec<String>,
}
fn public(registry: Registry) -> PublicRegistry {
    PublicRegistry {
        revision: registry.revision,
        servers: registry
            .servers
            .into_iter()
            .map(|s| PublicServer {
                id: s.id,
                name: s.name,
                harness_id: s.harness_id,
                enabled: s.enabled,
                kind: s.kind,
                command: s.command,
                args: s.args,
                url: s.url,
                env_keys: s.env.into_keys().collect(),
                header_keys: s.headers.into_keys().collect(),
            })
            .collect(),
    }
}
/// Entries that no longer satisfy the current rules are ignored, and the next save drops them.
/// Oversized or structurally corrupt data stays an error, and only `reset` can clear it: nothing
/// is guessed. An unreadable store is a different failure and never reaches this function.
fn parse(raw: Option<String>) -> Result<Registry, ServiceError> {
    let Some(raw) = raw else {
        return Ok(Registry {
            revision: 0,
            servers: vec![],
        });
    };
    if raw.len() > MAX_BYTES {
        return Err(corrupt());
    }
    let stored: StoredRegistry = serde_json::from_str(&raw).map_err(|_| corrupt())?;
    let registry = Registry {
        revision: stored.revision,
        servers: validation::usable(stored.servers),
    };
    validation::registry(&registry).map_err(|_| corrupt())?;
    Ok(registry)
}
/// Settings reads may prompt: a person is there to answer, and a skipped read must never
/// look like an empty registry that a save would then overwrite.
fn load(secrets: &dyn HarnessSecrets, user: &str) -> Result<Registry, ServiceError> {
    parse(secrets.user_mcp_config(user)?)
}
pub fn list(secrets: &dyn HarnessSecrets, user: &str) -> Result<PublicRegistry, ServiceError> {
    load(secrets, user).map(public)
}
fn persist(
    secrets: &dyn HarnessSecrets,
    user: &str,
    mut registry: Registry,
) -> Result<PublicRegistry, ServiceError> {
    registry.revision = registry.revision.checked_add(1).ok_or_else(unavailable)?;
    validation::registry(&registry)?;
    let json = serde_json::to_string(&registry).map_err(|_| unavailable())?;
    if json.len() > MAX_BYTES {
        return Err(invalid());
    }
    secrets.set_user_mcp_config(user, &json)?;
    Ok(public(registry))
}
pub fn upsert(
    secrets: &dyn HarnessSecrets,
    user: &str,
    input: Upsert,
) -> Result<PublicRegistry, ServiceError> {
    let _guard = serialized();
    let mut registry = load(secrets, user)?;
    if registry.revision != input.expected_revision {
        return Err(conflict());
    }
    let prior = match input.id.as_deref() {
        Some(id) => Some(
            registry
                .servers
                .iter()
                .find(|s| s.id == id)
                .ok_or_else(invalid)?,
        ),
        None => None,
    };
    // Omitted credentials belong only to the same executable/endpoint and agent.
    let same_destination = prior.is_some_and(|s| {
        s.harness_id == input.harness_id
            && s.kind == input.kind
            && s.command == input.command
            && s.args == input.args
            && s.url == input.url
    });
    let retain_env = same_destination && input.kind == "stdio";
    let retain_headers = same_destination && input.kind == "http";
    let server = Server {
        id: prior
            .map(|s| s.id.clone())
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string()),
        name: input.name,
        harness_id: input.harness_id,
        enabled: input.enabled,
        kind: input.kind,
        command: input.command,
        args: input.args,
        url: input.url,
        env: input.env.unwrap_or_else(|| {
            prior
                .filter(|s| retain_env && s.kind == "stdio")
                .map(|s| s.env.clone())
                .unwrap_or_default()
        }),
        headers: input.headers.unwrap_or_else(|| {
            prior
                .filter(|s| retain_headers && s.kind == "http")
                .map(|s| s.headers.clone())
                .unwrap_or_default()
        }),
    };
    if let Some(existing) = registry.servers.iter_mut().find(|s| s.id == server.id) {
        *existing = server;
    } else {
        registry.servers.push(server);
    }
    persist(secrets, user, registry)
}
pub fn remove(
    secrets: &dyn HarnessSecrets,
    user: &str,
    expected: u64,
    id: &str,
) -> Result<PublicRegistry, ServiceError> {
    let _guard = serialized();
    let mut registry = load(secrets, user)?;
    if registry.revision != expected {
        return Err(conflict());
    }
    let count = registry.servers.len();
    registry.servers.retain(|s| s.id != id);
    if count == registry.servers.len() {
        return Err(invalid());
    }
    persist(secrets, user, registry)
}
/// Clears a registry that cannot be read, so Settings is not stuck behind it. A readable registry,
/// however old, is refused: removing servers one by one is the way to change healthy settings.
/// An unreadable store fails before anything is judged, so a locked Keychain never looks damaged.
pub fn reset(secrets: &dyn HarnessSecrets, user: &str) -> Result<PublicRegistry, ServiceError> {
    let _guard = serialized();
    if parse(secrets.user_mcp_config(user)?).is_ok() {
        return Err(conflict());
    }
    persist(
        secrets,
        user,
        Registry {
            revision: 0,
            servers: vec![],
        },
    )
}
/// Called only by the native terminal launch capability. Other agents never read credentials.
pub fn terminal_config(
    secrets: &dyn HarnessSecrets,
    user: &str,
    agent_id: &str,
) -> Result<Option<String>, ServiceError> {
    if agent_id != "terminal:curated:copilot" {
        return Ok(None);
    }
    config(secrets, user, agent_id)
}
/// Called only after native conversation or terminal admission, never for generic requests.
pub(super) fn config(
    secrets: &dyn HarnessSecrets,
    user: &str,
    harness: &str,
) -> Result<Option<String>, ServiceError> {
    if !validation::supported(harness) {
        return Ok(None);
    }
    // Saved tools are optional, and starting a chat or terminal must not raise an access prompt
    // the person did not ask for. An unreadable store, silently or otherwise, means no tools.
    let Ok(registry) = secrets.user_mcp_config_unprompted(user).and_then(parse) else {
        return Ok(None);
    };
    let rows: Vec<_> = registry.servers.into_iter()
        .filter(|s| s.enabled && s.harness_id == harness)
        .map(|s| if s.kind == "stdio" { serde_json::json!({"name":s.name,"type":"stdio","command":s.command,"args":s.args,"env":s.env}) }
            else { serde_json::json!({"name":s.name,"type":"http","url":s.url,"headers":s.headers}) }).collect();
    if rows.is_empty() {
        return Ok(None);
    }
    serde_json::to_string(&rows)
        .map(Some)
        .map_err(|_| unavailable())
}

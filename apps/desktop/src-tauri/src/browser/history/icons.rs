//! Site icons for the history page, the way a browser shows them.
//!
//! ```text
//!   history page ── hosts on screen ─▶ browser_history_icons
//!     only hosts in this profile's history ─▶ cache (the profile's store)
//!        fresh ─▶ answer
//!        stale ─▶ GET https://<host>/favicon.ico (no cookies, small, bounded time)
//!                 an image ─▶ keep it | none ─▶ remember that | unreachable ─▶ ask later
//! ```
//!
//! An icon is asked for only from a site already in the profile's history,
//! the way a browser asks the site it shows; no other service learns which
//! sites they are. Icons live in the profile's store, so they are cleared
//! with its history and removed with the profile.

use std::collections::HashMap;
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use base64::Engine;
use rusqlite::{params, Connection, OptionalExtension};
use tauri::State;
use tokio::sync::Semaphore;
use tokio::task::JoinSet;

use super::recorder::now_ms;
use crate::browser::profile::{blocking, BrowserProfile};

pub(crate) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS site_icons (
    host       TEXT PRIMARY KEY NOT NULL,
    icon       TEXT,
    checked_ms INTEGER NOT NULL
);
";

/// Hosts answered per call; a page of history shows fewer.
const MAX_HOSTS: usize = 40;
const MAX_ICON_BYTES: usize = 64 * 1024;
const PARALLEL_FETCHES: usize = 6;
const FETCH_TIMEOUT: Duration = Duration::from_secs(3);
/// Bounds the whole call well inside the UI's IPC watchdog.
const ALL_FETCHES_TIMEOUT: Duration = Duration::from_secs(10);
const DAY_MS: i64 = 24 * 60 * 60 * 1000;
const KEEP_ICON_MS: i64 = 30 * DAY_MS;
const RETRY_MISSING_MS: i64 = 3 * DAY_MS;

/// What asking a site for its icon gave.
#[derive(Debug, PartialEq, Eq)]
enum Fetched {
    Icon(String),
    /// The site answered without one; asked again only after a while.
    Missing,
    /// No answer (offline, slow); asked again next time.
    Unknown,
}

/// Icons (`data:` URLs) for the sites in `hosts` that have one.
#[tauri::command]
pub async fn browser_history_icons(
    profile: State<'_, BrowserProfile>,
    hosts: Vec<String>,
) -> Result<HashMap<String, String>, String> {
    let mut hosts: Vec<String> = hosts.iter().filter_map(|host| clean_host(host)).collect();
    hosts.sort_unstable();
    hosts.dedup();
    hosts.truncate(MAX_HOSTS);
    let store = profile.store()?;
    let now = now_ms();
    let reader = store.clone();
    let (mut icons, stale) = blocking(move || reader.with(|c| cached(c, &hosts, now))).await?;
    if stale.is_empty() {
        return Ok(icons);
    }
    let fetched = fetch_all(stale).await;
    for (host, result) in &fetched {
        if let Fetched::Icon(icon) = result {
            icons.insert(host.clone(), icon.clone());
        }
    }
    blocking(move || store.with(|c| remember(c, &fetched, now))).await?;
    Ok(icons)
}

/// A plain domain name, lowercased: no port, path, address, or local name,
/// so a request can only ever go to a public site by name.
fn clean_host(host: &str) -> Option<String> {
    let host = host.trim().to_ascii_lowercase();
    let labels_ok = host.split('.').all(|label| {
        !label.is_empty()
            && label.len() <= 63
            && !label.starts_with('-')
            && !label.ends_with('-')
            && label
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    });
    let public = host.contains('.')
        && !host.ends_with(".local")
        && !host.ends_with(".localhost")
        && host.parse::<std::net::Ipv4Addr>().is_err();
    (host.len() <= 253 && labels_ok && public).then_some(host)
}

/// Split `hosts` into fresh icons and hosts to ask again, keeping only hosts
/// this profile has visited.
fn cached(
    connection: &Connection,
    hosts: &[String],
    now: i64,
) -> rusqlite::Result<(HashMap<String, String>, Vec<String>)> {
    let mut icons = HashMap::new();
    let mut stale = Vec::new();
    for host in hosts {
        if !visited(connection, host)? {
            continue;
        }
        let row: Option<(Option<String>, i64)> = connection
            .query_row(
                "SELECT icon, checked_ms FROM site_icons WHERE host = ?1",
                params![host],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        match row {
            Some((Some(icon), at)) if now - at < KEEP_ICON_MS => {
                icons.insert(host.clone(), icon);
            }
            Some((None, at)) if now - at < RETRY_MISSING_MS => {}
            _ => stale.push(host.clone()),
        }
    }
    Ok((icons, stale))
}

/// Whether any history address is on `host`. A range on the address key,
/// so it stays fast however long the history is.
fn visited(connection: &Connection, host: &str) -> rusqlite::Result<bool> {
    // "/" + 1 is "0": every address of the site sorts inside [site/, site0).
    connection
        .query_row(
            "SELECT 1 FROM history WHERE (url >= ?1 AND url < ?2) OR (url >= ?3 AND url < ?4) LIMIT 1",
            params![
                format!("https://{host}/"),
                format!("https://{host}0"),
                format!("http://{host}/"),
                format!("http://{host}0")
            ],
            |_| Ok(()),
        )
        .optional()
        .map(|found| found.is_some())
}

fn remember(
    connection: &mut Connection,
    fetched: &[(String, Fetched)],
    now: i64,
) -> rusqlite::Result<()> {
    let transaction = connection.transaction()?;
    for (host, result) in fetched {
        let icon = match result {
            Fetched::Icon(icon) => Some(icon.as_str()),
            Fetched::Missing => None,
            Fetched::Unknown => continue,
        };
        transaction.execute(
            "INSERT INTO site_icons (host, icon, checked_ms) VALUES (?1, ?2, ?3)
             ON CONFLICT (host) DO UPDATE SET icon = excluded.icon, checked_ms = excluded.checked_ms",
            params![host, icon, now],
        )?;
    }
    transaction.commit()
}

/// Drop icons too old to show, as history is pruned.
pub(crate) fn expire(connection: &Connection, now: i64) -> rusqlite::Result<()> {
    connection.execute(
        "DELETE FROM site_icons WHERE checked_ms < ?1",
        params![now - KEEP_ICON_MS],
    )?;
    Ok(())
}

pub(crate) fn clear(connection: &Connection) -> rusqlite::Result<()> {
    connection.execute("DELETE FROM site_icons", [])?;
    Ok(())
}

/// One client for every icon: no cookie store, short timeouts, and only
/// secure redirects, a few at most.
fn client() -> Option<&'static reqwest::Client> {
    static CLIENT: OnceLock<Option<reqwest::Client>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .timeout(FETCH_TIMEOUT)
                .user_agent(crate::browser::webview::BROWSER_USER_AGENT)
                .redirect(reqwest::redirect::Policy::custom(|attempt| {
                    if attempt.previous().len() >= 3 || attempt.url().scheme() != "https" {
                        attempt.stop()
                    } else {
                        attempt.follow()
                    }
                }))
                .build()
                .map_err(|_| tracing::warn!(target: "browser", "site icons are off"))
                .ok()
        })
        .as_ref()
}

/// Ask each site for its icon, a few at a time, within one time bound.
/// Anything unanswered by then is `Unknown` and simply asked next time.
async fn fetch_all(hosts: Vec<String>) -> Vec<(String, Fetched)> {
    let Some(client) = client() else {
        return Vec::new();
    };
    let gate = Arc::new(Semaphore::new(PARALLEL_FETCHES));
    let mut tasks = JoinSet::new();
    for host in hosts {
        let gate = gate.clone();
        tasks.spawn(async move {
            let Ok(_turn) = gate.acquire_owned().await else {
                return (host, Fetched::Unknown);
            };
            let fetched = fetch_one(client, &host).await;
            (host, fetched)
        });
    }
    let mut done = Vec::new();
    let _ = tokio::time::timeout(ALL_FETCHES_TIMEOUT, async {
        while let Some(joined) = tasks.join_next().await {
            if let Ok(result) = joined {
                done.push(result);
            }
        }
    })
    .await;
    // Still running past the bound: dropping the set cancels them.
    done
}

async fn fetch_one(client: &reqwest::Client, host: &str) -> Fetched {
    let Ok(mut response) = client
        .get(format!("https://{host}/favicon.ico"))
        .send()
        .await
    else {
        return Fetched::Unknown;
    };
    if !response.status().is_success()
        || response
            .content_length()
            .is_some_and(|length| length > MAX_ICON_BYTES as u64)
    {
        return Fetched::Missing;
    }
    let mut body = Vec::new();
    loop {
        match response.chunk().await {
            Ok(Some(chunk)) if body.len() + chunk.len() <= MAX_ICON_BYTES => {
                body.extend_from_slice(&chunk)
            }
            Ok(Some(_)) => return Fetched::Missing,
            Ok(None) => break,
            Err(_) => return Fetched::Unknown,
        }
    }
    image_data_url(&body).map_or(Fetched::Missing, Fetched::Icon)
}

/// A `data:` URL for an icon-shaped image, known by its first bytes; `None`
/// for anything else (an HTML error page served as the icon, say).
fn image_data_url(bytes: &[u8]) -> Option<String> {
    let mime = match bytes {
        [0x00, 0x00, 0x01, 0x00, ..] => "image/x-icon",
        [0x89, b'P', b'N', b'G', ..] => "image/png",
        [b'G', b'I', b'F', b'8', ..] => "image/gif",
        [0xFF, 0xD8, 0xFF, ..] => "image/jpeg",
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => "image/webp",
        _ => return None,
    };
    let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
    Some(format!("data:{mime};base64,{encoded}"))
}

#[cfg(test)]
#[path = "icons_tests.rs"]
mod tests;

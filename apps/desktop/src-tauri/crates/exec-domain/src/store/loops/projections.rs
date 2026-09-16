use super::*;

/// Queue the organization's copy of a definition.
pub fn enqueue_loop_projection(
    connection: &Connection,
    user_id: &str,
    record: &LoopRecord,
    deleted: bool,
    now_ms: i64,
) -> Result<(), String> {
    let project = project_identity(connection, &record.project_id)?;
    let payload = serde_json::json!({
        "canonicalRemote": project.canonical_remote,
        "repositoryOrigin": project.origin,
        "projectName": project.name,
        "name": record.name,
        "objective": record.objective,
        "type": record.loop_type,
        "state": record.state,
        "schedule": record.schedule,
        "maxRunSeconds": record.max_run_seconds,
        "version": record.version,
        "deleted": deleted,
    });
    enqueue_projection(
        connection,
        SyncTarget::Loop,
        &record.id,
        &record.id,
        user_id,
        &record.organization_id,
        &record.id,
        &payload.to_string(),
        record.version,
        now_ms,
    )
}

/// Queue the organization's copy of a Run summary.
///
/// It carries no path, no report body, and no objective: a summary is what
/// happened, not where it happened or what somebody wrote.
pub fn enqueue_run_projection(
    connection: &Connection,
    user_id: &str,
    run: &RunRecord,
    now_ms: i64,
) -> Result<(), String> {
    let organization_id: String = connection
        .query_row(
            "SELECT organization_id FROM loop_runs WHERE id = ?1",
            params![run.id],
            |row| row.get(0),
        )
        .map_err(db_error)?;
    let payload = serde_json::json!({
        "definitionVersion": run.definition_version,
        "triggerKind": run.trigger_kind,
        "status": run.status,
        "reasonCode": run.reason_code,
        "scheduledFor": run.scheduled_for_ms.map(to_rfc3339),
        "startedAt": run.started_at_ms.map(to_rfc3339),
        "finishedAt": run.terminal_at_ms.map(to_rfc3339),
        "version": run.version,
    });
    enqueue_projection(
        connection,
        SyncTarget::Run,
        &run.id,
        &run.loop_id,
        user_id,
        &organization_id,
        &run.loop_id,
        &payload.to_string(),
        run.version,
        now_ms,
    )
}

/// Insert or supersede one outbox row.
///
/// Superseding rather than appending is what keeps an offline burst bounded and
/// makes a version gap impossible: there is only ever one message per target, and
/// it always describes the current state.
///
/// A row that is currently claimed stays claimed. Resetting it to pending while
/// the request it describes is still in flight is what breaks the ordering this
/// table exists to guarantee: the pump would claim the newer payload and send
/// it beside the older one, and the organization could apply them in either
/// order. Keeping the claim means the newer payload waits, the in-flight
/// acknowledgement finds a version it no longer matches, and the row is
/// released for a second send with the newest state - one request at a time,
/// in order.
#[allow(clippy::too_many_arguments)]
fn enqueue_projection(
    connection: &Connection,
    target: SyncTarget,
    target_id: &str,
    serial_key: &str,
    user_id: &str,
    organization_id: &str,
    loop_id: &str,
    payload: &str,
    payload_version: i64,
    now_ms: i64,
) -> Result<(), String> {
    connection
        .execute(
            "INSERT INTO loop_sync_outbox(target_kind, target_id, serial_key, user_id, \
               organization_id, loop_id, payload, payload_version, state, attempt, \
               not_before_ms, created_at_ms, updated_at_ms) \
             VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'pending', 0, ?9, ?9, ?9) \
             ON CONFLICT(target_kind, target_id) DO UPDATE SET \
               payload = excluded.payload, payload_version = excluded.payload_version, \
               state = CASE WHEN loop_sync_outbox.state = 'claimed' THEN 'claimed' \
                            ELSE 'pending' END, \
               claimed_by = CASE WHEN loop_sync_outbox.state = 'claimed' \
                                 THEN loop_sync_outbox.claimed_by ELSE NULL END, \
               lease_until_ms = CASE WHEN loop_sync_outbox.state = 'claimed' \
                                     THEN loop_sync_outbox.lease_until_ms ELSE NULL END, \
               attempt = CASE WHEN loop_sync_outbox.state = 'claimed' \
                              THEN loop_sync_outbox.attempt ELSE 0 END, \
               not_before_ms = excluded.not_before_ms, last_reason_code = NULL, \
               updated_at_ms = excluded.updated_at_ms \
             WHERE excluded.payload_version >= loop_sync_outbox.payload_version",
            params![
                target.as_str(),
                target_id,
                serial_key,
                user_id,
                organization_id,
                loop_id,
                payload,
                payload_version,
                now_ms,
            ],
        )
        .map_err(db_error)?;
    Ok(())
}

/// How a Project is named to the organization: by its remote, not by anything
/// local.
pub struct ProjectIdentity {
    pub canonical_remote: String,
    pub origin: &'static str,
    pub name: String,
}

fn project_identity(connection: &Connection, project_id: &str) -> Result<ProjectIdentity, String> {
    let (name, remote_url): (String, Option<String>) = connection
        .query_row(
            "SELECT name, remote_url FROM repositories WHERE id = ?1",
            params![project_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(db_error)?;
    let canonical_remote = canonical_remote(remote_url.as_deref().unwrap_or_default());
    Ok(ProjectIdentity {
        origin: if canonical_remote.is_empty() {
            "local"
        } else {
            "remote"
        },
        canonical_remote,
        name,
    })
}

/// Normalize a Git remote into the identity an organization shares.
///
/// Two people who cloned the same repository, one over SSH and one over HTTPS,
/// are working on the same Project and must land on the same record. Only the
/// scheme and host are lowercased: paths are case-sensitive on many hosts, so
/// lowercasing one could merge two genuinely different repositories. An empty
/// result means local-only, which is never shared.
///
/// The same rule exists in `ui/features/plans/editor/model/plan-identity.ts` for Plans.
/// Consolidating them onto this one is worth doing, and is deliberately not done
/// inside this feature: it would change how existing Plans resolve their
/// repository, which is its own change with its own risk.
pub fn canonical_remote(remote_url: &str) -> String {
    let raw = remote_url.trim();
    if raw.is_empty() {
        return String::new();
    }
    let strip = |path: &str| {
        path.trim_end_matches('/')
            .trim_end_matches(".git")
            .trim_end_matches('/')
            .to_string()
    };
    // scp-style SSH: git@host:owner/repo.git
    if let Some((prefix, path)) = raw.split_once(':') {
        if let Some((_, host)) = prefix.split_once('@') {
            if !host.is_empty() && !path.starts_with("//") {
                return format!("{}/{}", host.to_lowercase(), strip(path));
            }
        }
    }
    if let Some((scheme_and_host, path)) = raw.split_once("://").and_then(|(_, rest)| {
        rest.split_once('/')
            .map(|(host, path)| (host.to_string(), path.to_string()))
    }) {
        let host = scheme_and_host
            .rsplit_once('@')
            .map(|(_, host)| host)
            .unwrap_or(&scheme_and_host)
            .to_lowercase();
        return format!("{host}/{}", strip(&path));
    }
    strip(raw)
}

fn to_rfc3339(ms: i64) -> String {
    chrono::DateTime::from_timestamp_millis(ms)
        .unwrap_or_else(|| chrono::DateTime::from_timestamp_millis(0).expect("epoch is valid"))
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

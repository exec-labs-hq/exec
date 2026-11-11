use super::super::*;

#[path = "usage_ownership.rs"]
mod ownership;

impl Store {
    /// Open a realtime session row and, when it continues a prior session,
    /// record the lineage link (feature 2026-07-27, T11). This is the writer the
    /// `realtime_sessions` table (T5.A) was created for: the rollover manager
    /// emits one of these per session so a multi-hour conversation is a single
    /// auditable chain. Idempotent on the session id.
    pub fn insert_realtime_session(&self, session: NewRealtimeSession<'_>) -> Result<(), String> {
        let connection = self.lock_connection()?;
        ownership::session(&connection, &session)?;
        connection
            .execute(
                "INSERT INTO realtime_sessions( \
                   id,conversation_id,user_id,provider,model,voice,predecessor_id,surface,started_at \
                 ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9) \
                 ON CONFLICT(id) DO NOTHING",
                params![
                    session.id,
                    session.conversation_id,
                    session.user_id,
                    session.provider,
                    session.model,
                    session.voice,
                    session.predecessor_id,
                    session.surface,
                    session.started_at,
                ],
            )
            .map_err(|error| match session.conversation_id {
                Some(conversation_id) => parented_db_error(error, "conversation", conversation_id),
                None => db_error(error),
            })?;
        Ok(())
    }

    /// Close a realtime session with the reason it ended. Only sets the end
    /// fields once, so a redelivered close does not overwrite the first reason.
    pub fn end_realtime_session(
        &self,
        user_id: &str,
        id: &str,
        reason: &str,
        ended_at: i64,
    ) -> Result<(), String> {
        let connection = self.lock_connection()?;
        ownership::existing_session(&connection, user_id, id)?;
        connection
            .execute(
                "UPDATE realtime_sessions SET ended_at=?2, end_reason=?3 \
                 WHERE id=?1 AND user_id=?4 AND ended_at IS NULL",
                params![id, ended_at, reason, user_id],
            )
            .map_err(db_error)?;
        Ok(())
    }

    /// Record one usage event into the local outbox. Idempotent on request_id:
    /// a re-record after a server write succeeded must not create a duplicate.
    pub fn record_usage_event(&self, usage: NewUsageEvent<'_>) -> Result<(), String> {
        let connection = self.lock_connection()?;
        ownership::usage(&connection, &usage)?;
        connection
            .execute(
                "INSERT INTO usage_events( \
                   id,request_id,user_id,organization_id,thread_id,realtime_session_id,capability,path,provider, \
                   model_requested,model_resolved,status,input_tokens,output_tokens, \
                   cached_read_tokens,audio_input_tokens,audio_output_tokens,total_tokens, \
                   audio_input_ms,audio_output_ms,cost_source,cost_accuracy,cost_status, \
                   total_cost_usd,created_at,updated_at,synced_at \
                 ) VALUES(?1,?2,?3,?26,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,?22,?23,?24,?24,?25) \
                 ON CONFLICT(request_id) DO NOTHING",
                params![
                    usage.id,
                    usage.request_id,
                    usage.user_id,
                    usage.thread_id,
                    usage.realtime_session_id,
                    usage.capability,
                    usage.path,
                    usage.provider,
                    usage.model_requested,
                    usage.model_resolved,
                    usage.status,
                    usage.input_tokens,
                    usage.output_tokens,
                    usage.cached_read_tokens,
                    usage.audio_input_tokens,
                    usage.audio_output_tokens,
                    usage.total_tokens,
                    usage.audio_input_ms,
                    usage.audio_output_ms,
                    usage.cost_source,
                    usage.cost_accuracy,
                    usage.cost_status,
                    usage.total_cost_usd,
                    usage.now,
                    usage.synced_at,
                    usage.organization_id,
                ],
            )
            .map_err(db_error)?;
        Ok(())
    }

    /// The next batch of unsynced usage, grouped by the organization that owned
    /// it when it happened.
    ///
    /// Grouping is the point: the drain must post each event to the
    /// organization that was active at capture time, so it selects the oldest
    /// pending event's owner and returns only that owner's events. `None` means
    /// pre-organization history, which still uses the legacy user-scoped route.
    ///
    /// Events retired with `unsendable_reason` are excluded so a permanently
    /// rejected event can never wedge the drain behind it.
    pub fn next_unsynced_usage_batch(
        &self,
        user_id: &str,
        limit: i64,
    ) -> Result<Option<UsageBatch>, String> {
        let connection = self.lock_connection()?;
        let owner: Option<Option<String>> = connection
            .query_row(
                "SELECT organization_id FROM usage_events \
                 WHERE user_id=?1 AND synced_at IS NULL AND unsendable_reason IS NULL \
                 ORDER BY created_at, request_id LIMIT 1",
                params![user_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?;
        let Some(owner) = owner else {
            return Ok(None);
        };
        let mut statement = connection
            .prepare(
                "SELECT request_id,provider,model_requested,model_resolved, \
                        input_tokens,output_tokens,cached_read_tokens,audio_input_tokens, \
                        audio_output_tokens,total_tokens,audio_input_ms,audio_output_ms, \
                        total_cost_usd,created_at \
                 FROM usage_events \
                 WHERE synced_at IS NULL AND unsendable_reason IS NULL \
                   AND organization_id IS ?1 AND user_id=?3 \
                 ORDER BY created_at, request_id LIMIT ?2",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![owner, limit, user_id], |row| {
                Ok(PendingUsageEvent {
                    request_id: row.get(0)?,
                    provider: row.get(1)?,
                    model_requested: row.get(2)?,
                    model_resolved: row.get(3)?,
                    input_tokens: row.get(4)?,
                    output_tokens: row.get(5)?,
                    cached_read_tokens: row.get(6)?,
                    audio_input_tokens: row.get(7)?,
                    audio_output_tokens: row.get(8)?,
                    total_tokens: row.get(9)?,
                    audio_input_ms: row.get(10)?,
                    audio_output_ms: row.get(11)?,
                    total_cost_usd: row.get(12)?,
                    created_at: row.get(13)?,
                })
            })
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        Ok(Some((owner, rows)))
    }

    /// Retire an event the server can never accept, such as usage for an
    /// organization the person has since left.
    ///
    /// The reason is a short safe code, never a provider or server message.
    pub fn mark_usage_unsendable(
        &self,
        user_id: &str,
        request_ids: &[String],
        reason: &str,
        now: i64,
    ) -> Result<(), String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction().map_err(db_error)?;
        {
            let mut statement = transaction
                .prepare(
                    "UPDATE usage_events SET unsendable_reason=?2, updated_at=?3 \
                     WHERE request_id=?1 AND user_id=?4 AND synced_at IS NULL",
                )
                .map_err(db_error)?;
            for request_id in request_ids {
                statement
                    .execute(params![request_id, reason, now, user_id])
                    .map_err(db_error)?;
            }
        }
        transaction.commit().map_err(db_error)?;
        Ok(())
    }

    /// Mark a usage row reconciled once the server has accepted it.
    pub fn mark_usage_synced(
        &self,
        user_id: &str,
        request_id: &str,
        now: i64,
    ) -> Result<(), String> {
        self.lock_connection()?
            .execute(
                "UPDATE usage_events SET synced_at=?2, updated_at=?2 WHERE request_id=?1 AND user_id=?3",
                params![request_id, now, user_id],
            )
            .map_err(db_error)?;
        Ok(())
    }
}

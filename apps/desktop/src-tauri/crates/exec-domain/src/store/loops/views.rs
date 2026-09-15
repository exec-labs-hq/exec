use super::*;

impl Store {
    /// The derived facts a Loop screen shows beside the definition.
    ///
    /// Gathered in one call so the index cannot issue a query per row, and so two
    /// screens cannot disagree about what "latest" means.
    pub fn loop_view_details(&self, loop_id: &str) -> Result<LoopViewDetails, String> {
        let connection = self.lock_connection()?;
        let project_name: String = connection
            .query_row(
                "SELECT p.name FROM loops l JOIN repositories p ON p.id = l.repository_id \
                 WHERE l.id = ?1",
                params![loop_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?
            .unwrap_or_default();
        let latest_run = connection
            .query_row(
                &format!(
                    "SELECT {RUN_COLUMNS} FROM loop_runs WHERE loop_id = ?1 \
                     ORDER BY created_at_ms DESC, id DESC LIMIT 1"
                ),
                params![loop_id],
                run_from_row,
            )
            .optional()
            .map_err(db_error)?;
        let latest_decision = connection
            .query_row(
                "SELECT decided_at_ms, occurrence_ms, decision, reason_code \
                 FROM loop_admission_decisions WHERE loop_id = ?1 \
                 ORDER BY decided_at_ms DESC, id DESC LIMIT 1",
                params![loop_id],
                |row| {
                    Ok(AdmissionDecision {
                        decided_at_ms: row.get(0)?,
                        occurrence_ms: row.get(1)?,
                        decision: row.get(2)?,
                        reason_code: row.get(3)?,
                    })
                },
            )
            .optional()
            .map_err(db_error)?;
        // Publishing state, which never affects execution: a Loop whose team copy
        // is stuck is still running perfectly well.
        let dead: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM loop_sync_outbox WHERE loop_id = ?1 AND state = 'dead'",
                params![loop_id],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        let pending: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM loop_sync_outbox WHERE loop_id = ?1 AND state <> 'dead'",
                params![loop_id],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        Ok(LoopViewDetails {
            project_name,
            latest_run,
            latest_decision,
            sync: if dead > 0 {
                SyncHealth::Dead
            } else if pending > 0 {
                SyncHealth::Pending
            } else {
                SyncHealth::Clear
            },
        })
    }

    /// The same derived facts, for every Loop in one organization, in a fixed
    /// number of queries.
    ///
    /// The index used to resolve each Loop on its own, which is five queries
    /// per row: a hundred Loops meant five hundred serialized SQLite round
    /// trips every time anything changed, and Loops refresh on every Run event.
    /// Four grouped queries answer the same question at any size.
    pub fn loop_index_details(
        &self,
        user_id: &str,
        organization_id: &str,
    ) -> Result<std::collections::HashMap<String, LoopViewDetails>, String> {
        use std::collections::HashMap;
        let connection = self.lock_connection()?;
        let mut details: HashMap<String, LoopViewDetails> = HashMap::new();

        {
            let mut statement = connection
                .prepare(
                    "SELECT l.id, p.name FROM loops l \
                     JOIN repositories p ON p.id = l.repository_id \
                     WHERE l.user_id = ?1 AND l.organization_id = ?2 \
                       AND l.deleted_at_ms IS NULL",
                )
                .map_err(db_error)?;
            let rows = statement
                .query_map(params![user_id, organization_id], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })
                .map_err(db_error)?;
            for row in rows {
                let (loop_id, project_name) = row.map_err(db_error)?;
                details.entry(loop_id).or_default().project_name = project_name;
            }
        }

        {
            let mut statement = connection
                .prepare(&format!(
                    "SELECT {} FROM ( \
                       SELECT r.*, ROW_NUMBER() OVER ( \
                         PARTITION BY r.loop_id ORDER BY r.created_at_ms DESC, r.id DESC) AS rank \
                       FROM loop_runs r \
                       WHERE r.user_id = ?1 AND r.organization_id = ?2 \
                     ) r WHERE r.rank = 1",
                    qualified_run_columns("r"),
                ))
                .map_err(db_error)?;
            let rows = statement
                .query_map(params![user_id, organization_id], run_from_row)
                .map_err(db_error)?;
            for row in rows {
                let run = row.map_err(db_error)?;
                let loop_id = run.loop_id.clone();
                details.entry(loop_id).or_default().latest_run = Some(run);
            }
        }

        {
            let mut statement = connection
                .prepare(
                    "SELECT loop_id, decided_at_ms, occurrence_ms, decision, reason_code FROM ( \
                       SELECT d.*, ROW_NUMBER() OVER ( \
                         PARTITION BY d.loop_id ORDER BY d.decided_at_ms DESC, d.id DESC) AS rank \
                       FROM loop_admission_decisions d \
                       JOIN loops l ON l.id = d.loop_id \
                       WHERE l.user_id = ?1 AND l.organization_id = ?2 \
                         AND l.deleted_at_ms IS NULL \
                     ) WHERE rank = 1",
                )
                .map_err(db_error)?;
            let rows = statement
                .query_map(params![user_id, organization_id], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        AdmissionDecision {
                            decided_at_ms: row.get(1)?,
                            occurrence_ms: row.get(2)?,
                            decision: row.get(3)?,
                            reason_code: row.get(4)?,
                        },
                    ))
                })
                .map_err(db_error)?;
            for row in rows {
                let (loop_id, decision) = row.map_err(db_error)?;
                details.entry(loop_id).or_default().latest_decision = Some(decision);
            }
        }

        {
            let mut statement = connection
                .prepare(
                    "SELECT loop_id, SUM(state = 'dead'), SUM(state <> 'dead') \
                     FROM loop_sync_outbox \
                     WHERE user_id = ?1 AND organization_id = ?2 GROUP BY loop_id",
                )
                .map_err(db_error)?;
            let rows = statement
                .query_map(params![user_id, organization_id], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, i64>(1)?,
                        row.get::<_, i64>(2)?,
                    ))
                })
                .map_err(db_error)?;
            for row in rows {
                let (loop_id, dead, pending) = row.map_err(db_error)?;
                let entry = details.entry(loop_id).or_default();
                entry.sync = if dead > 0 {
                    SyncHealth::Dead
                } else if pending > 0 {
                    SyncHealth::Pending
                } else {
                    SyncHealth::Clear
                };
            }
        }

        Ok(details)
    }
}

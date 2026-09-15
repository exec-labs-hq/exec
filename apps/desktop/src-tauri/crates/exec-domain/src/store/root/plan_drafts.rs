use super::super::*;

impl Store {
    pub fn plan_draft(&self, user_id: &str, plan_id: &str) -> Result<Option<PlanDraft>, String> {
        self.lock_connection()?
            .query_row(
                "SELECT plan_id,body,digest,updated_at FROM plan_drafts \
                 WHERE user_id=?1 AND plan_id=?2 AND kind='plan'",
                params![user_id, plan_id],
                |row| {
                    Ok(PlanDraft {
                        plan_id: row.get(0)?,
                        body: row.get(1)?,
                        digest: row.get(2)?,
                        updated_at: row.get(3)?,
                    })
                },
            )
            .optional()
            .map_err(db_error)
    }

    pub fn save_plan_draft(
        &self,
        user_id: &str,
        plan_id: &str,
        body: &str,
        digest: &str,
        expected_digest: Option<&str>,
    ) -> Result<(), String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction().map_err(db_error)?;
        let now = chrono::Utc::now().timestamp();
        let changed = match expected_digest {
            Some(expected) => transaction
                .execute(
                    "UPDATE plan_drafts SET body=?1,digest=?2,updated_at=?3 \
                     WHERE user_id=?4 AND plan_id=?5 AND kind='plan' AND digest=?6",
                    params![body, digest, now, user_id, plan_id, expected],
                )
                .map_err(db_error)?,
            None => transaction
                .execute(
                    "INSERT OR IGNORE INTO plan_drafts(user_id,plan_id,kind,body,digest,updated_at) \
                     VALUES(?1,?2,'plan',?3,?4,?5)",
                    params![user_id, plan_id, body, digest, now],
                )
                .map_err(db_error)?,
        };
        if changed != 1 {
            return Err("plan draft conflict".to_string());
        }
        transaction.commit().map_err(db_error)
    }

    pub fn save_local_plan_revision(
        &self,
        user_id: &str,
        plan_id: &str,
        revision: &LocalPlanRevision,
    ) -> Result<(), String> {
        self.lock_connection()?
            .execute(
                "INSERT INTO local_plan_revisions(\
                 user_id,plan_id,revision_id,aggregate_digest,tree_hash,documents_json,sub_plans_json,created_at\
                 ,base_branch,base_commit,planned_against_commit,working_tree_dirty\
                 ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)\
                 ON CONFLICT(user_id,revision_id) DO NOTHING",
                params![
                    user_id,
                    plan_id,
                    revision.revision_id,
                    revision.aggregate_digest,
                    revision.tree_hash,
                    revision.documents_json,
                    revision.sub_plans_json,
                    chrono::Utc::now().timestamp(),
                    revision.base_branch,
                    revision.base_commit,
                    revision.planned_against_commit,
                    i64::from(revision.working_tree_dirty),
                ],
            )
            .map_err(db_error)?;
        Ok(())
    }

    pub fn legacy_plan_scopes(&self) -> Result<Vec<LegacyPlanScope>, String> {
        let connection = self.connection.lock().map_err(|_| "store unavailable")?;
        let exists: bool = connection
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='legacy_plan_scopes_v18')",
                [],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        if !exists {
            return Ok(Vec::new());
        }
        let mut statement = connection
            .prepare(
                "SELECT scope.user_id,scope.plan_id,scope.worktree_path,repository.path \
                 FROM legacy_plan_scopes_v18 AS scope \
                 LEFT JOIN repositories AS repository ON repository.id=scope.repository_id \
                   AND repository.user_id=scope.user_id \
                 ORDER BY scope.worktree_path",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map([], |row| {
                Ok(LegacyPlanScope {
                    user_id: row.get(0)?,
                    plan_id: row.get(1)?,
                    worktree_path: row.get(2)?,
                    repository_path: row.get::<_, Option<String>>(3)?.unwrap_or_default(),
                })
            })
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        if rows.iter().any(|row| row.repository_path.is_empty()) {
            return Err("legacy plan scope has no registered repository".into());
        }
        Ok(rows)
    }

    pub fn reconciliation_repository_paths(&self) -> Result<Vec<String>, String> {
        let connection = self.connection.lock().map_err(|_| "store unavailable")?;
        let mut statement = connection
            .prepare(
                "SELECT DISTINCT path FROM repositories WHERE deleted_at IS NULL ORDER BY path",
            )
            .map_err(db_error)?;
        let paths = statement
            .query_map([], |row| row.get(0))
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        Ok(paths)
    }

    pub fn finish_legacy_plan_scope_cleanup(&self) -> Result<(), String> {
        self.connection
            .lock()
            .map_err(|_| "store unavailable".to_string())?
            .execute_batch("DROP TABLE IF EXISTS legacy_plan_scopes_v18")
            .map_err(db_error)
    }

    pub fn artifact_relocation_rows(
        &self,
        old_root: &Path,
    ) -> Result<Vec<RelocatableArtifact>, String> {
        let connection = self.connection.lock().map_err(|_| "store unavailable")?;
        let prefix = format!("{}%", old_root.to_string_lossy());
        let mut statement = connection
            .prepare(
                "SELECT artifact.id,artifact.conversation_id,artifact.sha256,artifact.storage_path, \
                        artifact.media_type,(SELECT block.label FROM conversation_item_content_blocks AS block \
                          WHERE block.artifact_id=artifact.id LIMIT 1),artifact.created_at \
                 FROM artifact_objects AS artifact \
                 WHERE artifact.storage_path LIKE ?1 ORDER BY artifact.id LIMIT 256",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map([prefix], |row| {
                Ok(RelocatableArtifact {
                    id: row.get(0)?,
                    conversation_id: row.get(1)?,
                    sha256: row.get(2)?,
                    storage_path: row.get(3)?,
                    media_type: row.get(4)?,
                    label: row.get(5)?,
                    created_at: row.get(6)?,
                })
            })
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        Ok(rows)
    }

    pub fn repoint_artifact(
        &self,
        artifact_id: &str,
        old_path: &str,
        new_path: &Path,
    ) -> Result<(), String> {
        let changed = self
            .connection
            .lock()
            .map_err(|_| "store unavailable".to_string())?
            .execute(
                "UPDATE artifact_objects SET storage_path=?1 WHERE id=?2 AND storage_path=?3",
                params![new_path.to_string_lossy(), artifact_id, old_path],
            )
            .map_err(db_error)?;
        if changed == 1 {
            Ok(())
        } else {
            Err("artifact changed during relocation".into())
        }
    }

    pub fn latest_local_plan_revision(
        &self,
        user_id: &str,
        plan_id: &str,
    ) -> Result<Option<LocalPlanRevision>, String> {
        self.lock_connection()?
            .query_row(
                "SELECT revision_id,aggregate_digest,tree_hash,documents_json,sub_plans_json,\
                        base_branch,base_commit,planned_against_commit,working_tree_dirty \
                 FROM local_plan_revisions WHERE user_id=?1 AND plan_id=?2 \
                 ORDER BY created_at DESC LIMIT 1",
                params![user_id, plan_id],
                |row| {
                    Ok(LocalPlanRevision {
                        revision_id: row.get(0)?,
                        aggregate_digest: row.get(1)?,
                        tree_hash: row.get(2)?,
                        documents_json: row.get(3)?,
                        sub_plans_json: row.get(4)?,
                        base_branch: row.get(5)?,
                        base_commit: row.get(6)?,
                        planned_against_commit: row.get(7)?,
                        working_tree_dirty: row.get::<_, i64>(8)? == 1,
                    })
                },
            )
            .optional()
            .map_err(db_error)
    }
}

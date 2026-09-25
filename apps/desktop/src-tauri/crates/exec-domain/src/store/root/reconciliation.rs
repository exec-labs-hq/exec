use std::path::Path;

use rusqlite::params;

use super::super::*;

impl Store {
    /// Repository roots that may own a managed worktree.
    ///
    /// Startup reconciliation is deliberately independent of a signed-in user:
    /// it must finish any local move left behind before authentication becomes
    /// available. Tombstoned repositories are excluded so cleanup never runs
    /// Git in a project that the person removed from the workspace.
    pub fn reconciliation_repository_paths(&self) -> Result<Vec<String>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT path FROM repositories \
                 WHERE deleted_at IS NULL AND path<>'' \
                 ORDER BY path",
            )
            .map_err(db_error)?;
        let repositories = statement
            .query_map([], |row| row.get(0))
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        Ok(repositories)
    }

    /// Artifacts still stored below the retired visible root.
    ///
    /// The prefix comparison avoids SQL `LIKE` so a valid `%` or `_` in a
    /// filesystem path cannot change the selection. Only direct descendants
    /// are eligible, which keeps a sibling such as `artifacts-old` out.
    pub fn artifact_relocation_rows(
        &self,
        old_root: &Path,
    ) -> Result<Vec<RelocatableArtifact>, String> {
        let old_root = old_root.to_string_lossy();
        let prefix = format!("{}/", old_root.trim_end_matches('/'));
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT id,conversation_id,sha256,storage_path,media_type,created_at \
                 FROM artifact_objects \
                 WHERE deleted_at IS NULL \
                   AND substr(storage_path, 1, length(?1))=?1 \
                 ORDER BY created_at,id",
            )
            .map_err(db_error)?;
        let artifacts = statement
            .query_map(params![prefix], |row| {
                Ok(RelocatableArtifact {
                    id: row.get(0)?,
                    conversation_id: row.get(1)?,
                    sha256: row.get(2)?,
                    storage_path: row.get(3)?,
                    media_type: row.get(4)?,
                    label: None,
                    created_at: row.get(5)?,
                })
            })
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        Ok(artifacts)
    }

    /// Commit a successful artifact move exactly once.
    ///
    /// The prior path is part of the predicate. If another recovery attempt
    /// already repointed or deleted this artifact, the caller must retain the
    /// original file instead of unlinking it under a stale assumption.
    pub fn repoint_artifact(
        &self,
        artifact_id: &str,
        previous_path: &str,
        next_path: &Path,
    ) -> Result<(), String> {
        let next_path = next_path.to_string_lossy();
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction().map_err(db_error)?;
        let changed = transaction
            .execute(
                "UPDATE artifact_objects \
                 SET storage_path=?1,entity_version=entity_version+1 \
                 WHERE id=?2 AND storage_path=?3 AND deleted_at IS NULL",
                params![next_path.as_ref(), artifact_id, previous_path],
            )
            .map_err(db_error)?;
        if changed != 1 {
            return Err("artifact changed during relocation".into());
        }
        transaction.commit().map_err(db_error)
    }
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use crate::store::test_support::store_with_conversation;

    #[test]
    fn reconciliation_rows_are_fenced_and_artifacts_can_be_repointed_once() {
        let store = store_with_conversation();
        {
            let connection = store.lock_connection().unwrap();
            connection
                .execute(
                    "INSERT INTO artifact_objects(\
                       id,user_id,conversation_id,sha256,byte_count,media_type,classification,storage_path,created_at\
                     ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
                    rusqlite::params![
                        "artifact-1",
                        "user-1",
                        "conversation-1",
                        "a".repeat(64),
                        4_i64,
                        "text/plain",
                        "tool_output",
                        "/visible/artifacts/old.txt",
                        1_i64,
                    ],
                )
                .unwrap();
        }

        assert_eq!(
            store.reconciliation_repository_paths().unwrap(),
            vec!["/tmp/exec"]
        );
        let rows = store
            .artifact_relocation_rows(Path::new("/visible/artifacts"))
            .unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].conversation_id, "conversation-1");
        assert_eq!(rows[0].storage_path, "/visible/artifacts/old.txt");

        store
            .repoint_artifact(
                "artifact-1",
                "/visible/artifacts/old.txt",
                Path::new("/private/conversations/conversation-1/old.txt"),
            )
            .unwrap();
        assert!(store
            .artifact_relocation_rows(Path::new("/visible/artifacts"))
            .unwrap()
            .is_empty());
        assert!(store
            .repoint_artifact(
                "artifact-1",
                "/visible/artifacts/old.txt",
                Path::new("/private/conversations/conversation-1/second.txt"),
            )
            .is_err());
    }
}

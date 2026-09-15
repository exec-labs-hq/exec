use rusqlite::{params, OptionalExtension, Transaction};

use super::super::{db_error, Store};
use super::eligibility::hash_text;
use super::{RepositorySharingMode, RepositorySharingStatus};

const POLICY_VERSION: &str = "2026-08-02";

impl Store {
    pub fn repository_sharing_statuses(
        &self,
        user_id: &str,
    ) -> Result<Vec<RepositorySharingStatus>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT repository.id,policy.id,policy.effective_at \
                 FROM repositories AS repository \
                 LEFT JOIN repository_data_policies AS policy \
                   ON policy.repository_id=repository.id AND policy.disabled_at IS NULL \
                 WHERE repository.user_id=?1 AND repository.deleted_at IS NULL \
                 ORDER BY repository.name COLLATE NOCASE,repository.id",
            )
            .map_err(db_error)?;
        let statuses = statement
            .query_map([user_id], |row| {
                let policy_id: Option<String> = row.get(1)?;
                Ok(RepositorySharingStatus {
                    repository_id: row.get(0)?,
                    mode: if policy_id.is_some() {
                        RepositorySharingMode::ShareForImprovement
                    } else {
                        RepositorySharingMode::LocalOnly
                    },
                    policy_id,
                    effective_at: row.get(2)?,
                })
            })
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        Ok(statuses)
    }

    pub fn repository_sharing_status(
        &self,
        user_id: &str,
        repository_id: &str,
    ) -> Result<RepositorySharingStatus, String> {
        let connection = self.lock_connection()?;
        let policy = connection
            .query_row(
                "SELECT id,effective_at FROM repository_data_policies \
                 WHERE repository_id=?1 AND user_id=?2 AND disabled_at IS NULL \
                 ORDER BY effective_at DESC LIMIT 1",
                params![repository_id, user_id],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)),
            )
            .optional()
            .map_err(db_error)?;
        Ok(match policy {
            Some((policy_id, effective_at)) => RepositorySharingStatus {
                repository_id: repository_id.into(),
                mode: RepositorySharingMode::ShareForImprovement,
                policy_id: Some(policy_id),
                effective_at: Some(effective_at),
            },
            None => RepositorySharingStatus {
                repository_id: repository_id.into(),
                mode: RepositorySharingMode::LocalOnly,
                policy_id: None,
                effective_at: None,
            },
        })
    }

    /// Enable sharing for future eligible activity in one owned repository.
    /// Existing local history is intentionally never queued here.
    pub fn enable_repository_sharing(
        &self,
        user_id: &str,
        repository_id: &str,
        now: i64,
    ) -> Result<RepositorySharingStatus, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction().map_err(db_error)?;
        let owned = transaction
            .query_row(
                "SELECT 1 FROM repositories WHERE id=?1 AND user_id=?2 AND deleted_at IS NULL",
                params![repository_id, user_id],
                |_| Ok(()),
            )
            .optional()
            .map_err(db_error)?
            .is_some();
        if !owned {
            return Err("unknown repository".into());
        }
        transaction
            .execute(
                "UPDATE repository_data_policies SET disabled_at=?1 \
                 WHERE repository_id=?2 AND user_id=?3 AND disabled_at IS NULL",
                params![now, repository_id, user_id],
            )
            .map_err(db_error)?;
        let policy_id = uuid::Uuid::new_v4().to_string();
        let snapshot_id = uuid::Uuid::new_v4().to_string();
        let snapshot_sha256 = hash_text(&format!(
            "{policy_id}:{repository_id}:{user_id}:share_for_improvement:{POLICY_VERSION}:{now}"
        ));
        transaction
            .execute(
                "INSERT INTO repository_data_policies( \
                   id,repository_id,user_id,mode,policy_version,effective_at,created_at \
                 ) VALUES(?1,?2,?3,'share_for_improvement',?4,?5,?5)",
                params![policy_id, repository_id, user_id, POLICY_VERSION, now],
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "INSERT INTO collection_policy_snapshots( \
                   id,policy_id,repository_id,user_id,mode,policy_version,effective_at,created_at,snapshot_sha256 \
                 ) VALUES(?1,?2,?3,?4,'share_for_improvement',?5,?6,?6,?7)",
                params![snapshot_id, policy_id, repository_id, user_id, POLICY_VERSION, now, snapshot_sha256],
            )
            .map_err(db_error)?;
        ensure_installation(&transaction, now).map_err(db_error)?;
        transaction.commit().map_err(db_error)?;
        Ok(RepositorySharingStatus {
            repository_id: repository_id.into(),
            mode: RepositorySharingMode::ShareForImprovement,
            policy_id: Some(policy_id),
            effective_at: Some(now),
        })
    }

    /// Stop collection immediately and remove every payload that has not been
    /// delivered. Previously issued receipts remain untouched because they no
    /// longer contain an uploadable local payload.
    pub fn disable_repository_sharing(
        &self,
        user_id: &str,
        repository_id: &str,
        now: i64,
    ) -> Result<bool, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction().map_err(db_error)?;
        let changed = transaction
            .execute(
                "UPDATE repository_data_policies SET disabled_at=?1 \
                 WHERE repository_id=?2 AND user_id=?3 AND disabled_at IS NULL",
                params![now, repository_id, user_id],
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "DELETE FROM cloud_collection_outbox \
                 WHERE repository_id=?1 AND user_id=?2 AND delivered_at IS NULL",
                params![repository_id, user_id],
            )
            .map_err(db_error)?;
        transaction.commit().map_err(db_error)?;
        Ok(changed > 0)
    }
}

fn ensure_installation(transaction: &Transaction<'_>, now: i64) -> Result<String, rusqlite::Error> {
    let existing = transaction
        .query_row(
            "SELECT id FROM collection_installations WHERE singleton=1",
            [],
            |row| row.get(0),
        )
        .optional()?;
    if let Some(id) = existing {
        return Ok(id);
    }
    let id = uuid::Uuid::new_v4().to_string();
    transaction.execute(
        "INSERT INTO collection_installations(singleton,id,created_at) VALUES(1,?1,?2)",
        params![id, now],
    )?;
    Ok(id)
}

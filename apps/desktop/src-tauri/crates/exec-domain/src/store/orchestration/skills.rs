use rusqlite::params;

use super::super::{db_error, Store};
use super::types::SkillInstallation;

impl Store {
    // -- machine-local skill publish state ----------------------------------

    pub fn record_skill_installation(
        &self,
        destination: &str,
        skill_name: &str,
        state: &str,
        conflict_detail: Option<&str>,
        now_ms: i64,
    ) -> Result<(), String> {
        let guard = self.lock_connection()?;
        guard
            .execute(
                "INSERT INTO orchestration_skill_installations(
                   destination, skill_name, state, conflict_detail, observed_at_ms
                 ) VALUES(?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(destination, skill_name) DO UPDATE SET
                   state = excluded.state,
                   conflict_detail = excluded.conflict_detail,
                   observed_at_ms = excluded.observed_at_ms",
                params![destination, skill_name, state, conflict_detail, now_ms],
            )
            .map_err(db_error)?;
        Ok(())
    }

    /// Forget a built-in skill that Exec previously installed and has since
    /// withdrawn. This record is machine state, so leaving it behind would
    /// falsely advertise a skill that is no longer present on disk.
    pub fn remove_skill_installation(
        &self,
        destination: &str,
        skill_name: &str,
    ) -> Result<(), String> {
        self.lock_connection()?
            .execute(
                "DELETE FROM orchestration_skill_installations
                 WHERE destination=?1 AND skill_name=?2",
                params![destination, skill_name],
            )
            .map_err(db_error)?;
        Ok(())
    }

    pub fn skill_installations(&self) -> Result<Vec<SkillInstallation>, String> {
        let guard = self.lock_connection()?;
        let mut statement = guard
            .prepare(
                "SELECT destination, skill_name, state, conflict_detail, observed_at_ms
                 FROM orchestration_skill_installations
                 ORDER BY skill_name, destination",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map([], |row| {
                Ok(SkillInstallation {
                    destination: row.get(0)?,
                    skill_name: row.get(1)?,
                    state: row.get(2)?,
                    conflict_detail: row.get(3)?,
                    observed_at_ms: row.get(4)?,
                })
            })
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        Ok(rows)
    }
}

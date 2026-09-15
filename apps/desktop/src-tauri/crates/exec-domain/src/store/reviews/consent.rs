use rusqlite::{params, OptionalExtension};

use super::super::{db_error, Store};

// --- workspace source-disclosure consent -------------------------------------
//
// Consent is enforced here rather than remembered in the renderer. A person's
// uncommitted source is only sent to a provider they approved, and an approval
// a caller merely asserts is not an approval - it is a parameter.

impl Store {
    /// Whether this account has approved sending workspace source to a harness
    /// provider at the current consent version.
    pub fn has_review_consent(
        &self,
        user_id: &str,
        harness_id: &str,
        consent_version: i64,
    ) -> Result<bool, String> {
        let granted: Option<i64> = self
            .lock_connection()?
            .query_row(
                "SELECT consent_version FROM review_provider_consent \
                 WHERE user_id=?1 AND harness_id=?2",
                params![user_id, harness_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?;
        // A stored version below the current one is an approval for a narrower
        // disclosure than the one being asked for, so it does not carry over.
        Ok(granted == Some(consent_version))
    }

    pub fn grant_review_consent(
        &self,
        user_id: &str,
        harness_id: &str,
        consent_version: i64,
    ) -> Result<(), String> {
        let now = chrono::Utc::now().timestamp();
        self.lock_connection()?
            .execute(
                "INSERT INTO review_provider_consent(user_id,harness_id,consent_version,granted_at) \
                 VALUES(?1,?2,?3,?4) \
                 ON CONFLICT(user_id,harness_id) DO UPDATE SET \
                   consent_version=excluded.consent_version, granted_at=excluded.granted_at",
                params![user_id, harness_id, consent_version, now],
            )
            .map_err(db_error)?;
        Ok(())
    }

    /// Every harness this account has approved at the current consent version.
    pub fn review_consented_harnesses(
        &self,
        user_id: &str,
        consent_version: i64,
    ) -> Result<Vec<String>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT harness_id FROM review_provider_consent \
                 WHERE user_id=?1 AND consent_version=?2 ORDER BY harness_id",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![user_id, consent_version], |row| row.get(0))
            .map_err(db_error)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(db_error)
    }

    pub fn revoke_review_consent(&self, user_id: &str) -> Result<(), String> {
        self.lock_connection()?
            .execute(
                "DELETE FROM review_provider_consent WHERE user_id=?1",
                params![user_id],
            )
            .map_err(db_error)?;
        Ok(())
    }
}

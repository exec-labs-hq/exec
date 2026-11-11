use super::super::*;
use serde::Serialize;

/// The agent a person chose to answer spoken work in one project.
///
/// Storage is a preference, never evidence that the agent is installed or signed in.
/// Readiness is checked against the live inventory each time voice work is admitted.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryVoiceAgent {
    pub repository_id: String,
    pub harness_id: String,
    pub model_id: Option<String>,
    pub updated_at_ms: i64,
}

/// Agent and model ids are short identifiers. Anything else is refused before it is stored.
pub fn valid_voice_agent_id(value: &str, max: usize) -> bool {
    !value.is_empty()
        && value.len() <= max
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.' | b':' | b'/'))
}

impl Store {
    pub fn repository_voice_agent(
        &self,
        user_id: &str,
        repository_id: &str,
    ) -> Result<Option<RepositoryVoiceAgent>, String> {
        self.lock_connection()?
            .query_row(
                "SELECT agent.repository_id,agent.harness_id,agent.model_id,agent.updated_at
                 FROM repository_voice_agent AS agent
                 JOIN repositories AS repository ON repository.id=agent.repository_id
                   AND repository.user_id=agent.user_id AND repository.deleted_at IS NULL
                 WHERE agent.user_id=?1 AND agent.repository_id=?2",
                params![user_id, repository_id],
                |row| {
                    Ok(RepositoryVoiceAgent {
                        repository_id: row.get(0)?,
                        harness_id: row.get(1)?,
                        model_id: row.get(2)?,
                        updated_at_ms: row.get(3)?,
                    })
                },
            )
            .optional()
            .map_err(db_error)
    }

    /// Saves the choice only for a project this person owns. One atomic statement.
    pub fn set_repository_voice_agent(
        &self,
        user_id: &str,
        repository_id: &str,
        harness_id: &str,
        model_id: Option<&str>,
        now_ms: i64,
    ) -> Result<RepositoryVoiceAgent, String> {
        if !valid_voice_agent_id(harness_id, 64)
            || model_id.is_some_and(|m| !valid_voice_agent_id(m, 200))
        {
            return Err("That agent choice is not valid.".into());
        }
        self.lock_connection()?
            .query_row(
                "INSERT INTO repository_voice_agent(repository_id,user_id,harness_id,model_id,updated_at)
                 SELECT repository.id,repository.user_id,?3,?4,?5
                 FROM repositories AS repository
                 WHERE repository.id=?2 AND repository.user_id=?1 AND repository.deleted_at IS NULL
                 ON CONFLICT(repository_id,user_id) DO UPDATE SET
                   harness_id=excluded.harness_id,model_id=excluded.model_id,updated_at=excluded.updated_at
                 RETURNING repository_id,harness_id,model_id,updated_at",
                params![user_id, repository_id, harness_id, model_id, now_ms],
                |row| {
                    Ok(RepositoryVoiceAgent {
                        repository_id: row.get(0)?,
                        harness_id: row.get(1)?,
                        model_id: row.get(2)?,
                        updated_at_ms: row.get(3)?,
                    })
                },
            )
            .optional()
            .map_err(db_error)?
            .ok_or_else(|| "Project is unavailable.".to_string())
    }

    pub fn clear_repository_voice_agent(
        &self,
        user_id: &str,
        repository_id: &str,
    ) -> Result<(), String> {
        self.lock_connection()?
            .execute(
                "DELETE FROM repository_voice_agent WHERE user_id=?1 AND repository_id=?2",
                params![user_id, repository_id],
            )
            .map_err(db_error)?;
        Ok(())
    }
}

#[cfg(test)]
#[path = "repository_voice_agent_tests.rs"]
mod tests;

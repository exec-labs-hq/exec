use super::super::*;

impl Store {
    /// Return the current user's explicit harness executable overrides.
    ///
    /// The map is intentionally sparse: absent means use the platform PATH.
    /// Paths are local-machine preferences, not portable workspace data.
    pub fn harness_executable_paths(
        &self,
        user_id: &str,
    ) -> Result<std::collections::HashMap<String, String>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT harness_id, executable_path FROM harness_installations \
                 WHERE user_id=?1 AND executable_path IS NOT NULL",
            )
            .map_err(db_error)?;
        let paths = statement
            .query_map([user_id], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(db_error)?
            .collect::<Result<std::collections::HashMap<_, _>, _>>()
            .map_err(db_error)?;
        Ok(paths)
    }

    /// Return the harnesses the user explicitly enabled on this machine.
    ///
    /// Installation detection remains runtime truth. This preference only
    /// decides whether an otherwise ready harness may appear in the composer.
    pub fn enabled_harness_ids(
        &self,
        user_id: &str,
    ) -> Result<std::collections::HashSet<String>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT harness_id FROM harness_enablements \
                 WHERE user_id=?1 AND enabled=1",
            )
            .map_err(db_error)?;
        let enabled = statement
            .query_map([user_id], |row| row.get::<_, String>(0))
            .map_err(db_error)?
            .collect::<Result<std::collections::HashSet<_>, _>>()
            .map_err(db_error)?;
        Ok(enabled)
    }

    /// The stored managed-chat choice for one harness: `Some(true)` or
    /// `Some(false)` when the user decided, `None` when they never did. Read
    /// only; it never creates a row.
    pub fn harness_enablement(
        &self,
        user_id: &str,
        harness_id: &str,
    ) -> Result<Option<bool>, String> {
        use rusqlite::OptionalExtension;
        self.lock_connection()?
            .query_row(
                "SELECT enabled FROM harness_enablements WHERE user_id=?1 AND harness_id=?2",
                [user_id, harness_id],
                |row| row.get::<_, i64>(0),
            )
            .optional()
            .map(|value| value.map(|enabled| enabled != 0))
            .map_err(db_error)
    }

    /// Persist the user's explicit composer visibility choice without touching
    /// executable overrides or any vendor-owned configuration.
    pub fn set_harness_enabled(
        &self,
        user_id: &str,
        harness_id: &str,
        enabled: bool,
        now: i64,
    ) -> Result<(), String> {
        self.lock_connection()?
            .execute(
                "INSERT INTO harness_enablements(user_id,harness_id,enabled,updated_at) \
                 VALUES(?1,?2,?3,?4) \
                 ON CONFLICT(user_id,harness_id) DO UPDATE SET \
                   enabled=excluded.enabled, updated_at=excluded.updated_at",
                params![user_id, harness_id, i64::from(enabled), now],
            )
            .map_err(db_error)?;
        Ok(())
    }

    /// Persist or clear one explicit executable override.
    ///
    /// A `None` value removes the row rather than recording an ambiguous empty
    /// path, so all callers get the simple invariant "row exists means custom".
    pub fn set_harness_executable_path(
        &self,
        user_id: &str,
        harness_id: &str,
        executable_path: Option<&str>,
        now: i64,
    ) -> Result<(), String> {
        let connection = self.lock_connection()?;
        if let Some(executable_path) = executable_path {
            connection
                .execute(
                    "INSERT INTO harness_installations(user_id,harness_id,executable_path,updated_at) \
                     VALUES(?1,?2,?3,?4) \
                     ON CONFLICT(user_id,harness_id) DO UPDATE SET \
                       executable_path=excluded.executable_path, updated_at=excluded.updated_at",
                    params![user_id, harness_id, executable_path, now],
                )
                .map_err(db_error)?;
        } else {
            connection
                .execute(
                    "DELETE FROM harness_installations WHERE user_id=?1 AND harness_id=?2",
                    params![user_id, harness_id],
                )
                .map_err(db_error)?;
        }
        Ok(())
    }

    // -----------------------------------------------------------------------
    // Custom Terminal agent definitions
    //
    // Curated Terminal agents are compiled into the application and are never
    // stored here. These rows are only a person's own CLI definitions.
    // -----------------------------------------------------------------------

    /// Every custom Terminal agent this user has defined, ordered for display.
    pub fn terminal_agent_definitions(
        &self,
        user_id: &str,
    ) -> Result<Vec<StoredTerminalAgent>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT id, label, description, program, launch_args, probe_args, enabled, \
                        verified_at, verified_version, schema_version, created_at, updated_at \
                 FROM terminal_agent_definitions WHERE user_id=?1 \
                 ORDER BY label COLLATE NOCASE ASC, id ASC",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map([user_id], |row| {
                Ok(StoredTerminalAgent {
                    id: row.get(0)?,
                    label: row.get(1)?,
                    description: row.get(2)?,
                    program: row.get(3)?,
                    launch_args_json: row.get(4)?,
                    probe_args_json: row.get(5)?,
                    enabled: row.get::<_, i64>(6)? != 0,
                    verified_at: row.get(7)?,
                    verified_version: row.get(8)?,
                    schema_version: row.get(9)?,
                    created_at: row.get(10)?,
                    updated_at: row.get(11)?,
                })
            })
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        Ok(rows)
    }

    /// One custom Terminal agent, scoped to its owner.
    ///
    /// The user scope is part of the lookup rather than a check afterwards, so
    /// there is no shape of this call that can read another account's row.
    pub fn terminal_agent_definition(
        &self,
        user_id: &str,
        id: &str,
    ) -> Result<Option<StoredTerminalAgent>, String> {
        Ok(self
            .terminal_agent_definitions(user_id)?
            .into_iter()
            .find(|definition| definition.id == id))
    }

    /// Insert or replace one custom Terminal agent.
    ///
    /// Callers must have completed a successful probe first: `verified_at` and
    /// `verified_version` describe the exact program and argv being written, and
    /// the launch path refuses to start a definition that has neither.
    pub fn upsert_terminal_agent_definition(
        &self,
        user_id: &str,
        definition: &StoredTerminalAgent,
    ) -> Result<(), String> {
        self.lock_connection()?
            .execute(
                "INSERT INTO terminal_agent_definitions( \
                   user_id,id,label,description,program,launch_args,probe_args,enabled, \
                   verified_at,verified_version,schema_version,created_at,updated_at \
                 ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13) \
                 ON CONFLICT(user_id,id) DO UPDATE SET \
                   label=excluded.label, \
                   description=excluded.description, \
                   program=excluded.program, \
                   launch_args=excluded.launch_args, \
                   probe_args=excluded.probe_args, \
                   enabled=excluded.enabled, \
                   verified_at=excluded.verified_at, \
                   verified_version=excluded.verified_version, \
                   schema_version=excluded.schema_version, \
                   updated_at=excluded.updated_at",
                params![
                    user_id,
                    definition.id,
                    definition.label,
                    definition.description,
                    definition.program,
                    definition.launch_args_json,
                    definition.probe_args_json,
                    i64::from(definition.enabled),
                    definition.verified_at,
                    definition.verified_version,
                    definition.schema_version,
                    definition.created_at,
                    definition.updated_at,
                ],
            )
            .map_err(db_error)?;
        Ok(())
    }

    /// Remove one custom Terminal agent. Returns whether a row was deleted.
    pub fn delete_terminal_agent_definition(
        &self,
        user_id: &str,
        id: &str,
    ) -> Result<bool, String> {
        let removed = self
            .lock_connection()?
            .execute(
                "DELETE FROM terminal_agent_definitions WHERE user_id=?1 AND id=?2",
                params![user_id, id],
            )
            .map_err(db_error)?;
        Ok(removed > 0)
    }

    /// Flip enablement without touching verification or launch configuration.
    pub fn set_terminal_agent_definition_enabled(
        &self,
        user_id: &str,
        id: &str,
        enabled: bool,
        now: i64,
    ) -> Result<bool, String> {
        let updated = self
            .lock_connection()?
            .execute(
                "UPDATE terminal_agent_definitions SET enabled=?3, updated_at=?4 \
                 WHERE user_id=?1 AND id=?2",
                params![user_id, id, i64::from(enabled), now],
            )
            .map_err(db_error)?;
        Ok(updated > 0)
    }
}

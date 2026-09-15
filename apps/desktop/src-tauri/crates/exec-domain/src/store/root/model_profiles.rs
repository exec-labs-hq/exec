use super::super::*;

impl Store {
    /// Seed the built-in default model profiles if none exist yet. Idempotent:
    /// safe to call on every boot. Built-ins are user_id NULL.
    pub fn seed_default_model_profiles(&self) -> Result<(), String> {
        let now = chrono::Utc::now().timestamp();
        let connection = self.lock_connection()?;
        let realtime_model = std::env::var("EXEC_REALTIME_MODEL")
            .ok()
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| "gpt-realtime".to_string());
        let realtime_voice = std::env::var("EXEC_REALTIME_VOICE")
            .ok()
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| "ash".to_string());
        let voice_params =
            serde_json::json!({"voice": realtime_voice, "effort": "low"}).to_string();
        // (purpose, tier, provider, model_id, params_json, is_default)
        let builtins: Vec<(&str, &str, &str, String, String, i64)> = vec![
            ("voice", "fast", "openai", realtime_model, voice_params, 1),
            (
                "agent",
                "fast",
                "anthropic",
                "claude-haiku-4-5".to_string(),
                "{}".to_string(),
                0,
            ),
            (
                "agent",
                "balanced",
                "anthropic",
                "claude-sonnet-4-6".to_string(),
                "{}".to_string(),
                1,
            ),
            (
                "agent",
                "powerful",
                "anthropic",
                "claude-opus-4-6".to_string(),
                "{}".to_string(),
                0,
            ),
        ];
        for (purpose, tier, provider, model_id, params, is_default) in builtins {
            connection
                .execute(
                    "INSERT INTO model_profiles( \
                       id,user_id,purpose,tier,provider,model_id,params_json,is_default, \
                       created_at,updated_at \
                     ) VALUES(?1,NULL,?2,?3,?4,?5,?6,?7,?8,?8) \
                     ON CONFLICT(id) DO NOTHING",
                    params![
                        format!("builtin:{purpose}:{tier}"),
                        purpose,
                        tier,
                        provider,
                        model_id,
                        params,
                        is_default,
                        now,
                    ],
                )
                .map_err(db_error)?;
        }
        Ok(())
    }

    /// Resolve the default model for a purpose: the user's default if set,
    /// otherwise the built-in. Returns None if neither exists.
    /// Consumed by the realtime host and worker router as they migrate off the
    /// config enums (T7/T13); the durable resolution lands here first.
    pub fn default_model_profile(
        &self,
        user_id: &str,
        purpose: &str,
    ) -> Result<Option<ModelProfile>, String> {
        let connection = self.lock_connection()?;
        // Prefer a user-owned default, fall back to the built-in (user_id NULL).
        connection
            .query_row(
                "SELECT id,purpose,tier,provider,model_id,params_json,is_default \
                 FROM model_profiles \
                 WHERE purpose=?1 AND is_default=1 AND deleted_at IS NULL \
                   AND (user_id=?2 OR user_id IS NULL) \
                 ORDER BY user_id IS NULL LIMIT 1",
                params![purpose, user_id],
                |row| {
                    Ok(ModelProfile {
                        id: row.get(0)?,
                        purpose: row.get(1)?,
                        tier: row.get(2)?,
                        provider: row.get(3)?,
                        model_id: row.get(4)?,
                        params_json: row.get(5)?,
                        is_default: row.get::<_, i64>(6)? != 0,
                    })
                },
            )
            .optional()
            .map_err(db_error)
    }
}

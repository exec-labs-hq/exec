use super::super::*;

impl Store {
    /// Seed the built-in default model profiles if none exist yet. Idempotent:
    /// safe to call on every boot. Built-ins are user_id NULL.
    pub fn seed_default_model_profiles(&self) -> Result<(), String> {
        let now = chrono::Utc::now().timestamp();
        let connection = self.lock_connection()?;
        let live_model = std::env::var("EXEC_LIVE_MODEL")
            .ok()
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| "gemini-4-live".to_string());
        let live_voice = std::env::var("EXEC_LIVE_VOICE")
            .ok()
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| "Puck".to_string());
        let voice_params = serde_json::json!({"voice": live_voice, "effort": "low"}).to_string();
        // (purpose, tier, provider, model_id, params_json, is_default)
        let builtins: [(&str, &str, &str, &str, &str, i64); 4] = [
            ("voice", "fast", "google", &live_model, &voice_params, 1),
            ("agent", "fast", "anthropic", "claude-haiku-4-5", "{}", 0),
            (
                "agent",
                "balanced",
                "anthropic",
                "claude-sonnet-4-6",
                "{}",
                1,
            ),
            ("agent", "powerful", "anthropic", "claude-opus-4-6", "{}", 0),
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
        connection
            .execute(
                "UPDATE model_profiles \
                 SET provider='google', model_id=?1, params_json=?2, updated_at=?3 \
                 WHERE id='builtin:voice:fast' \
                   AND (provider='openai' OR model_id='gemini-3.8-live')",
                params![&live_model, &voice_params, now],
            )
            .map_err(db_error)?;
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seed_default_model_profiles_migrates_any_legacy_openai_voice_fast_builtin() {
        let store = Store::open_in_memory().expect("open store");
        {
            let connection = store.lock_connection().expect("lock connection");
            connection
                .execute(
                    "UPDATE model_profiles \
                     SET provider='openai', model_id='gpt-live-1', params_json='{\"voice\":\"alloy\"}' \
                     WHERE id='builtin:voice:fast'",
                    [],
                )
                .expect("seed legacy openai voice profile");
        }

        store
            .seed_default_model_profiles()
            .expect("re-seed default model profiles");

        let profile = store
            .default_model_profile("user-1", "voice")
            .expect("query default voice profile")
            .expect("voice profile present");
        assert_eq!(profile.id, "builtin:voice:fast");
        assert_eq!(profile.provider, "google");
        assert_eq!(profile.model_id, "gemini-4-live");
        assert!(
            profile.params_json.contains("Puck"),
            "expected params_json to contain Puck, got {}",
            profile.params_json
        );
    }

    #[test]
    fn seed_default_model_profiles_moves_a_stored_gemini_3_8_voice_builtin_to_gemini_4() {
        let store = Store::open_in_memory().expect("open store");
        {
            let connection = store.lock_connection().expect("lock connection");
            connection
                .execute(
                    "UPDATE model_profiles SET model_id='gemini-3.8-live' \
                     WHERE id='builtin:voice:fast'",
                    [],
                )
                .expect("store the previous voice model");
        }

        store
            .seed_default_model_profiles()
            .expect("re-seed default model profiles");

        let profile = store
            .default_model_profile("user-1", "voice")
            .expect("query default voice profile")
            .expect("voice profile present");
        assert_eq!(profile.model_id, "gemini-4-live");
    }
}

use super::*;
use std::sync::Mutex;
#[derive(Default)]
pub(super) struct Secrets(pub(super) Mutex<BTreeMap<String, String>>);
impl HarnessSecrets for Secrets {
    fn harness_api_key(&self, _: &str, _: &str) -> Result<Option<String>, String> {
        Ok(None)
    }
    fn set_harness_api_key(&self, _: &str, _: &str, _: Option<&str>) -> Result<(), ServiceError> {
        Ok(())
    }
    fn user_mcp_config(&self, user: &str) -> Result<Option<String>, ServiceError> {
        Ok(self.0.lock().unwrap().get(user).cloned())
    }
    fn set_user_mcp_config(&self, user: &str, config: &str) -> Result<(), ServiceError> {
        self.0.lock().unwrap().insert(user.into(), config.into());
        Ok(())
    }
}
pub(super) static TEST_LOCK: Mutex<()> = Mutex::new(());
#[test]
fn user_mcp_terminal_targets_are_separate_from_managed_agents() {
    let _test = TEST_LOCK.lock().unwrap();
    let secrets = Secrets::default();
    let row = serde_json::json!({"expected_revision":0,"name":"docs","harness_id":"terminal:curated:copilot","enabled":true,"type":"http","url":"https://example.com/mcp","headers":{"Authorization":"terminal-secret"}});
    let saved = upsert(&secrets, "u", serde_json::from_value(row).unwrap()).unwrap();
    assert!(!serde_json::to_string(&saved)
        .unwrap()
        .contains("terminal-secret"));
    assert!(config(&secrets, "u", "copilot").unwrap().is_none());
    assert!(config(&secrets, "other", "terminal:curated:copilot")
        .unwrap()
        .is_none());
    assert!(config(&secrets, "u", "terminal:curated:copilot")
        .unwrap()
        .unwrap()
        .contains("terminal-secret"));
    let query = serde_json::json!({"expected_revision":1,"name":"query","harness_id":"terminal:curated:copilot","enabled":true,"type":"http","url":"https://example.com/mcp?token=private-marker"});
    assert!(upsert(&secrets, "u", serde_json::from_value(query).unwrap()).is_err());
}
pub(super) fn input() -> serde_json::Value {
    serde_json::json!({"expected_revision":0,"name":"docs","harness_id":"codex","enabled":true,"type":"stdio","command":"npx","args":["-y","docs-mcp"],"env":{"API_KEY":"private-marker"}})
}
#[test]
fn user_mcp_registry_preserves_write_only_secrets_and_detects_stale_edits() {
    let _test = TEST_LOCK.lock().unwrap();
    let secrets = Secrets::default();
    let first = upsert(&secrets, "u", serde_json::from_value(input()).unwrap()).unwrap();
    let value = serde_json::to_value(&first).unwrap();
    assert!(!value.to_string().contains("private-marker"));
    assert_eq!(
        value["servers"][0]["envKeys"],
        serde_json::json!(["API_KEY"])
    );
    let id = value["servers"][0]["id"].as_str().unwrap();
    let mut edit = input();
    edit.as_object_mut().unwrap().remove("env");
    edit["id"] = id.into();
    edit["expected_revision"] = 1.into();
    upsert(&secrets, "u", serde_json::from_value(edit.clone()).unwrap()).unwrap();
    assert!(config(&secrets, "u", "codex")
        .unwrap()
        .unwrap()
        .contains("private-marker"));
    assert!(
        matches!(upsert(&secrets, "u", serde_json::from_value(edit.clone()).unwrap()), Err(e) if e.code == "user_mcp_conflict")
    );
    edit["expected_revision"] = 2.into();
    edit["env"] = serde_json::json!({});
    upsert(&secrets, "u", serde_json::from_value(edit).unwrap()).unwrap();
    assert!(!config(&secrets, "u", "codex")
        .unwrap()
        .unwrap()
        .contains("private-marker"));
    assert!(config(&secrets, "other", "codex").unwrap().is_none());
    remove(&secrets, "u", 3, id).unwrap();
    assert!(config(&secrets, "u", "codex").unwrap().is_none());
}
#[test]
fn user_mcp_validation_refuses_unsafe_or_unknown_configuration() {
    let _test = TEST_LOCK.lock().unwrap();
    for (key, value) in [
        ("name", serde_json::json!("EXEC_secret")),
        ("name", serde_json::json!("exec-canvas-tools")),
        ("command", serde_json::json!("\nrun")),
        ("env", serde_json::json!({"EXEC_MCP_TOKEN":"bad"})),
        ("env", serde_json::json!({"API_KEY":"bad\nvalue"})),
        ("harness_id", serde_json::json!("unsupported")),
    ] {
        let mut row = input();
        row[key] = value;
        assert!(upsert(
            &Secrets::default(),
            "u",
            serde_json::from_value(row).unwrap()
        )
        .is_err());
    }
    let mut shell = input();
    shell["command"] = "sh".into();
    shell["args"] = serde_json::json!(["-c", "echo bad"]);
    assert!(upsert(
        &Secrets::default(),
        "u",
        serde_json::from_value(shell).unwrap()
    )
    .is_err());
    let mut unknown = input();
    unknown["secret_extra"] = true.into();
    assert!(serde_json::from_value::<Upsert>(unknown).is_err());
}
#[test]
fn user_mcp_http_is_local_or_encrypted_and_excludes_inline_credentials() {
    let _test = TEST_LOCK.lock().unwrap();
    for (url, valid) in [
        ("http://127.0.0.1:8080/mcp", true),
        ("http://[::1]:8080/mcp", true),
        ("https://example.com/mcp", true),
        ("http://example.com/mcp", false),
        ("https://token@example.com/mcp", false),
        ("https://example.com/#secret", false),
    ] {
        let row = serde_json::json!({"expected_revision":0,"name":"docs","harness_id":"codex","enabled":true,"type":"http","url":url,"headers":{"Authorization":"secret"}});
        assert_eq!(
            upsert(
                &Secrets::default(),
                "u",
                serde_json::from_value(row).unwrap()
            )
            .is_ok(),
            valid,
            "{url}"
        );
    }
}
#[test]
fn user_mcp_corrupt_or_oversized_registry_fails_closed() {
    let _test = TEST_LOCK.lock().unwrap();
    let secrets = Secrets::default();
    secrets
        .0
        .lock()
        .unwrap()
        .insert("u".into(), "invalid secret marker".into());
    let error = list(&secrets, "u").err().unwrap();
    assert_eq!(error.code, "mcp_settings_corrupt");
    assert!(!error.message.contains("marker"));
    secrets
        .0
        .lock()
        .unwrap()
        .insert("u".into(), "x".repeat(MAX_BYTES + 1));
    assert_eq!(
        list(&secrets, "u").err().unwrap().code,
        "mcp_settings_corrupt"
    );
}
#[test]
fn user_mcp_registry_rejects_duplicates_and_keeps_disabled_rows_private() {
    let _test = TEST_LOCK.lock().unwrap();
    let secrets = Secrets::default();
    upsert(&secrets, "u", serde_json::from_value(input()).unwrap()).unwrap();
    let mut duplicate = input();
    duplicate["expected_revision"] = 1.into();
    duplicate["name"] = "DOCS".into();
    assert!(upsert(&secrets, "u", serde_json::from_value(duplicate).unwrap()).is_err());
    let mut disabled = input();
    disabled["expected_revision"] = 1.into();
    disabled["name"] = "disabled".into();
    disabled["enabled"] = false.into();
    upsert(&secrets, "u", serde_json::from_value(disabled).unwrap()).unwrap();
    let wire: serde_json::Value =
        serde_json::from_str(&config(&secrets, "u", "codex").unwrap().unwrap()).unwrap();
    assert_eq!(wire.as_array().unwrap().len(), 1);
    assert_eq!(wire[0]["name"], "docs");
    assert!(config(&secrets, "u", "claude_code").unwrap().is_none());
    let mut row = input();
    row["expected_revision"] = 2.into();
    row["name"] = "too_many_args".into();
    row["args"] = serde_json::json!(vec!["x"; 129]);
    assert!(upsert(&secrets, "u", serde_json::from_value(row).unwrap()).is_err());
    let row = serde_json::json!({"expected_revision":2,"name":"headers","harness_id":"codex","enabled":true,"type":"http","url":"https://example.com","headers":{"Authorization":"secret","authorization":"secret"}});
    assert!(upsert(&secrets, "u", serde_json::from_value(row).unwrap()).is_err());
    assert_eq!(list(&secrets, "u").unwrap().revision, 2);
}
#[test]
fn user_mcp_mutation_failure_preserves_old_registry_and_safe_errors() {
    let _test = TEST_LOCK.lock().unwrap();
    struct Unwritable(Secrets);
    impl HarnessSecrets for Unwritable {
        fn harness_api_key(&self, _: &str, _: &str) -> Result<Option<String>, String> {
            Ok(None)
        }
        fn set_harness_api_key(
            &self,
            _: &str,
            _: &str,
            _: Option<&str>,
        ) -> Result<(), ServiceError> {
            Ok(())
        }
        fn user_mcp_config(&self, user: &str) -> Result<Option<String>, ServiceError> {
            self.0.user_mcp_config(user)
        }
        fn set_user_mcp_config(&self, _: &str, _: &str) -> Result<(), ServiceError> {
            Err(unavailable())
        }
    }
    let secrets = Secrets::default();
    upsert(&secrets, "u", serde_json::from_value(input()).unwrap()).unwrap();
    let before = secrets.0.lock().unwrap()["u"].clone();
    let secrets = Unwritable(secrets);
    let id = list(&secrets, "u").unwrap().servers[0].id.clone();
    let error = remove(&secrets, "u", 1, &id).err().unwrap();
    assert!(!error.message.contains("private-marker"));
    assert_eq!(secrets.0 .0.lock().unwrap()["u"], before);
}
#[test]
fn user_mcp_transport_changes_discard_previous_transport_secrets() {
    let _test = TEST_LOCK.lock().unwrap();
    let secrets = Secrets::default();
    let first = upsert(&secrets, "u", serde_json::from_value(input()).unwrap()).unwrap();
    let id = first.servers[0].id.clone();
    let http = serde_json::json!({"expected_revision":1,"id":id,"name":"docs","harness_id":"codex","enabled":true,"type":"http","url":"https://example.com/mcp","headers":{"Authorization":"http-secret"}});
    upsert(&secrets, "u", serde_json::from_value(http).unwrap()).unwrap();
    let wire = config(&secrets, "u", "codex").unwrap().unwrap();
    assert!(!wire.contains("private-marker"));
    assert!(wire.contains("http-secret"));
    let stdio = serde_json::json!({"expected_revision":2,"id":id,"name":"docs","harness_id":"codex","enabled":true,"type":"stdio","command":"npx","args":[]});
    upsert(&secrets, "u", serde_json::from_value(stdio).unwrap()).unwrap();
    let wire = config(&secrets, "u", "codex").unwrap().unwrap();
    assert!(!wire.contains("http-secret"));
}
#[test]
fn user_mcp_changed_destinations_do_not_inherit_saved_credentials() {
    let _test = TEST_LOCK.lock().unwrap();
    for field in ["harness_id", "command", "args"] {
        let secrets = Secrets::default();
        let first = upsert(&secrets, "u", serde_json::from_value(input()).unwrap()).unwrap();
        let mut edit = input();
        edit.as_object_mut().unwrap().remove("env");
        edit["expected_revision"] = 1.into();
        edit["id"] = first.servers[0].id.clone().into();
        edit[field] = match field {
            "harness_id" => "claude_code".into(),
            "command" => "other-command".into(),
            _ => serde_json::json!(["other-package"]),
        };
        let harness = edit["harness_id"].as_str().unwrap().to_string();
        upsert(&secrets, "u", serde_json::from_value(edit).unwrap()).unwrap();
        assert!(
            !config(&secrets, "u", &harness)
                .unwrap()
                .unwrap()
                .contains("private-marker"),
            "{field}"
        );
    }
    let secrets = Secrets::default();
    let first = upsert(&secrets, "u", serde_json::from_value(serde_json::json!({"expected_revision":0,"name":"docs","harness_id":"codex","enabled":true,"type":"http","url":"https://first.example/mcp","headers":{"Authorization":"private-marker"}})).unwrap()).unwrap();
    let edit = serde_json::json!({"expected_revision":1,"id":first.servers[0].id,"name":"docs","harness_id":"codex","enabled":true,"type":"http","url":"https://other.example/mcp"});
    upsert(&secrets, "u", serde_json::from_value(edit).unwrap()).unwrap();
    assert!(!config(&secrets, "u", "codex")
        .unwrap()
        .unwrap()
        .contains("private-marker"));
}

//! Registry hardening: shell guard, stale entries and concurrent saves.
use super::tests::{input, Secrets, TEST_LOCK};
use super::*;

#[test]
fn user_mcp_inline_shell_scripts_are_refused_without_blocking_script_arguments() {
    let refused = |command: &str, args: &[&str]| {
        let args: Vec<String> = args.iter().map(|arg| (*arg).to_owned()).collect();
        validation::inline_shell_script(command, &args)
    };
    for (command, args) in [
        ("sh", vec!["-c", "echo"]),
        ("/bin/bash", vec!["-lc", "echo"]),
        ("zsh", vec!["-o", "errexit", "-c", "echo"]),
        ("BASH.EXE", vec!["-c", "echo"]),
        ("cmd", vec!["/d", "/c", "echo"]),
        ("pwsh", vec!["-NoProfile", "-Command", "echo"]),
    ] {
        assert!(refused(command, &args), "{command} {args:?}");
    }
    for (command, args) in [
        // Arguments after the script or `--` belong to the script, not the shell.
        ("bash", vec!["run.sh", "-config"]),
        ("sh", vec!["--", "-c"]),
        ("bash", vec!["--norc", "run.sh"]),
        (
            "pwsh",
            vec!["-ExecutionPolicy", "Bypass", "-File", "run.ps1"],
        ),
        ("npx", vec!["-c", "x"]),
    ] {
        assert!(!refused(command, &args), "{command} {args:?}");
    }
}
#[test]
fn user_mcp_entries_that_fail_current_rules_do_not_hide_the_valid_ones() {
    let _test = TEST_LOCK.lock().unwrap();
    let secrets = Secrets::default();
    let saved = upsert(&secrets, "u", serde_json::from_value(input()).unwrap()).unwrap();
    // A stale entry as an older release could have stored it, now a reserved name.
    let mut stored: serde_json::Value =
        serde_json::from_str(&secrets.0.lock().unwrap()["u"]).unwrap();
    let mut stale = stored["servers"][0].clone();
    stale["id"] = "stale".into();
    stale["name"] = "exec".into();
    stored["servers"].as_array_mut().unwrap().push(stale);
    secrets
        .0
        .lock()
        .unwrap()
        .insert("u".into(), stored.to_string());
    assert_eq!(list(&secrets, "u").unwrap().servers.len(), 1);
    assert!(config(&secrets, "u", "codex")
        .unwrap()
        .unwrap()
        .contains("private-marker"));
    // The next save writes only what is valid, so the stale entry cannot return.
    let mut edit = input();
    edit["id"] = saved.servers[0].id.clone().into();
    edit["expected_revision"] = 1.into();
    edit.as_object_mut().unwrap().remove("env");
    upsert(&secrets, "u", serde_json::from_value(edit).unwrap()).unwrap();
    assert!(!secrets.0.lock().unwrap()["u"].contains("stale"));
}
#[test]
fn user_mcp_concurrent_saves_wait_instead_of_reporting_false_conflicts() {
    struct Slow(Secrets);
    impl HarnessSecrets for Slow {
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
        fn set_user_mcp_config(&self, user: &str, config: &str) -> Result<(), ServiceError> {
            std::thread::sleep(std::time::Duration::from_millis(100));
            self.0.set_user_mcp_config(user, config)
        }
    }
    let secrets = std::sync::Arc::new(Slow(Secrets::default()));
    let barrier = std::sync::Arc::new(std::sync::Barrier::new(2));
    let saves: Vec<_> = ["first", "second"]
        .into_iter()
        .map(|user| {
            let (secrets, barrier) = (secrets.clone(), barrier.clone());
            std::thread::spawn(move || {
                barrier.wait();
                upsert(&*secrets, user, serde_json::from_value(input()).unwrap()).is_ok()
            })
        })
        .collect();
    // Different people have separate registries, so neither save conflicts.
    assert!(saves.into_iter().all(|save| save.join().unwrap()));
}
/// Distinct answers for a read that may prompt and one that never does.
struct Split {
    prompted: Option<String>,
    unprompted: Option<String>,
}
impl HarnessSecrets for Split {
    fn harness_api_key(&self, _: &str, _: &str) -> Result<Option<String>, String> {
        Ok(None)
    }
    fn set_harness_api_key(&self, _: &str, _: &str, _: Option<&str>) -> Result<(), ServiceError> {
        Ok(())
    }
    fn user_mcp_config(&self, _: &str) -> Result<Option<String>, ServiceError> {
        Ok(self.prompted.clone())
    }
    fn user_mcp_config_unprompted(&self, _: &str) -> Result<Option<String>, ServiceError> {
        Ok(self.unprompted.clone())
    }
}
#[test]
fn user_mcp_chats_never_prompt_and_settings_never_mistake_a_skipped_read_for_empty() {
    let _test = TEST_LOCK.lock().unwrap();
    let store = Secrets::default();
    upsert(&store, "u", serde_json::from_value(input()).unwrap()).unwrap();
    let saved = store.0.lock().unwrap()["u"].clone();
    // The item exists, but reading it silently would need a prompt, so that read sees nothing.
    let skipped = Split {
        prompted: Some(saved.clone()),
        unprompted: None,
    };
    assert!(config(&skipped, "u", "codex").unwrap().is_none());
    assert_eq!(list(&skipped, "u").unwrap().servers.len(), 1);
    // The silent read is the only one a chat start uses.
    let silent = Split {
        prompted: None,
        unprompted: Some(saved),
    };
    assert!(config(&silent, "u", "codex")
        .unwrap()
        .unwrap()
        .contains("private-marker"));
    assert!(list(&silent, "u").unwrap().servers.is_empty());
}
#[test]
fn user_mcp_reset_clears_only_a_registry_that_cannot_be_read() {
    let _test = TEST_LOCK.lock().unwrap();
    let secrets = Secrets::default();
    secrets
        .0
        .lock()
        .unwrap()
        .insert("u".into(), "damaged marker".into());
    let cleared = reset(&secrets, "u").unwrap();
    assert!(cleared.servers.is_empty());
    assert!(!secrets.0.lock().unwrap()["u"].contains("marker"));
    // The registry is usable again, and its revision keeps moving forward.
    let mut row = input();
    row["expected_revision"] = serde_json::json!(list(&secrets, "u").unwrap().revision);
    assert_eq!(
        upsert(&secrets, "u", serde_json::from_value(row).unwrap())
            .unwrap()
            .servers
            .len(),
        1
    );
    // Healthy settings are never reset, so a stale window cannot wipe them.
    let before = secrets.0.lock().unwrap()["u"].clone();
    assert_eq!(
        reset(&secrets, "u").err().unwrap().code,
        "user_mcp_conflict"
    );
    assert_eq!(secrets.0.lock().unwrap()["u"], before);
}
#[test]
fn user_mcp_reset_never_judges_a_store_it_could_not_open() {
    let _test = TEST_LOCK.lock().unwrap();
    struct Locked;
    impl HarnessSecrets for Locked {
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
        fn user_mcp_config(&self, _: &str) -> Result<Option<String>, ServiceError> {
            Err(unavailable())
        }
        fn set_user_mcp_config(&self, _: &str, _: &str) -> Result<(), ServiceError> {
            panic!("a locked store must never be written");
        }
    }
    assert_eq!(
        reset(&Locked, "u").err().unwrap().code,
        "mcp_settings_unavailable"
    );
}

use super::*;
use crate::hotkey::TalkKeys;

fn temp(name: &str) -> std::path::PathBuf {
    let dir =
        std::env::temp_dir().join(format!("exec-voice-settings-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir.join("voice-settings.json")
}

#[test]
fn a_missing_file_is_the_defaults_and_creates_nothing() {
    let path = temp("missing");
    assert_eq!(load(&path), VoicePreferences::default());
    assert!(!path.exists());
}

#[test]
fn what_is_saved_is_loaded_back() {
    let path = temp("round-trip");
    let saved = VoicePreferences {
        enabled: true,
        talk_keys: TalkKeys::CommandControl,
        voice: Some("cedar".into()),
        ..Default::default()
    };
    save(&path, &saved).unwrap();
    assert_eq!(load(&path), saved);
}

#[test]
fn saving_leaves_no_staging_file_and_replaces_the_old_content() {
    let path = temp("replace");
    save(&path, &VoicePreferences::default()).unwrap();
    let second = VoicePreferences {
        voice: Some("verse".into()),
        ..Default::default()
    };
    save(&path, &second).unwrap();
    assert_eq!(load(&path), second);
    assert!(!path.with_extension("json.tmp").exists());
}

#[test]
fn saving_creates_the_folder() {
    let dir = temp("folder").parent().unwrap().join("nested/deeper");
    let path = dir.join("voice-settings.json");
    save(&path, &VoicePreferences::default()).unwrap();
    assert!(path.exists());
}

#[test]
fn a_damaged_file_is_set_aside_and_defaults_are_used() {
    let path = temp("damaged");
    fs::write(&path, b"{ not json").unwrap();
    assert_eq!(load(&path), VoicePreferences::default());
    assert!(!path.exists());
    assert_eq!(
        fs::read(path.with_extension("json.corrupt")).unwrap(),
        b"{ not json"
    );
}

#[test]
fn a_file_with_a_disallowed_value_is_set_aside() {
    let path = temp("bad-voice");
    fs::write(&path, br#"{"voice":"nonexistent"}"#).unwrap();
    assert_eq!(load(&path), VoicePreferences::default());
    assert!(path.with_extension("json.corrupt").exists());
}

#[test]
fn an_oversized_file_is_never_read_whole() {
    let path = temp("huge");
    fs::write(&path, vec![b' '; (MAX_FILE_BYTES + 1) as usize]).unwrap();
    assert_eq!(load(&path), VoicePreferences::default());
    assert!(path.with_extension("json.corrupt").exists());
}

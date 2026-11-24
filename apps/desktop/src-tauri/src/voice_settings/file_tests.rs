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
    assert!(load(&path).enabled);
    assert!(!path.exists());
}

#[test]
fn what_is_saved_is_loaded_back() {
    let path = temp("round-trip");
    let saved = VoicePreferences {
        enabled: false,
        talk_keys: TalkKeys::RightOption,
        voice: Some("Puck".into()),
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
        voice: Some("Fenrir".into()),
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
fn legacy_voices_follow_the_new_default_without_losing_saved_preferences() {
    for voice in [
        "marin", "cedar", "alloy", "ash", "ballad", "coral", "echo", "sage", "shimmer", "verse",
    ] {
        let path = temp(&format!("legacy-{voice}"));
        let content = format!(
            r#"{{"enabled":true,"talkKeys":"command_control","voice":"{voice}","spokenReplies":false,"futureSetting":1}}"#
        );
        fs::write(&path, &content).unwrap();

        let loaded = load(&path);
        assert_eq!(loaded.voice, None, "{voice} should follow the new default");
        assert!(loaded.enabled);
        assert_eq!(loaded.talk_keys, TalkKeys::LeftOption);
        assert!(!loaded.spoken_replies);
        assert_eq!(fs::read_to_string(&path).unwrap(), content);
        assert!(!path.with_extension("json.corrupt").exists());
    }
}

#[test]
fn an_oversized_file_is_never_read_whole() {
    let path = temp("huge");
    fs::write(&path, vec![b' '; (MAX_FILE_BYTES + 1) as usize]).unwrap();
    assert_eq!(load(&path), VoicePreferences::default());
    assert!(path.with_extension("json.corrupt").exists());
}

#[test]
fn a_file_from_before_the_wake_word_loads_with_it_off_and_a_saved_choice_is_kept() {
    let path = temp("wake-word");
    fs::write(
        &path,
        br#"{"enabled":true,"talkKeys":"left_option","spokenReplies":true}"#,
    )
    .unwrap();
    assert!(
        !load(&path).wake_word,
        "nothing listens unless it was chosen"
    );
    let chosen = VoicePreferences {
        wake_word: true,
        ..Default::default()
    };
    save(&path, &chosen).unwrap();
    assert!(load(&path).wake_word);
}

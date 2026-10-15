use std::fs;
use std::path::Path;

use super::{fixture::Fixture, DuplicateStage};

/// Shared history as the host writes it: one record file in `generations/`.
fn write_history(wiring: &Path, text: &[u8]) {
    fs::create_dir_all(wiring.join("generations")).unwrap();
    fs::write(wiring.join(HISTORY), text).unwrap();
}

const HISTORY: &str = "generations/gen_1.json";

#[test]
fn wiring_regression_losing_duplicate_cannot_replace_the_winners_history() {
    let fixture = Fixture::new();
    let winner = DuplicateStage::create(&fixture.grant).unwrap();
    let loser = DuplicateStage::create(&fixture.grant).unwrap();
    let winner_wiring = winner.wiring_directory();
    assert_ne!(winner_wiring, loser.wiring_directory());
    assert!(!fixture.root.join(".exec/design/copy").exists());
    write_history(winner_wiring, b"winner history");
    winner.publish("copy").unwrap();
    let loser_wiring = loser.wiring_directory();
    write_history(loser_wiring, b"loser history");
    assert_eq!(loser.publish("copy").unwrap_err().code, "name_taken");
    loser.cleanup_after_settlement().unwrap();
    assert!(!loser_wiring.exists());
    assert_eq!(
        fs::read(fixture.root.join(".exec/design/copy").join(HISTORY)).unwrap(),
        b"winner history"
    );
}

#[test]
fn cancellation_retains_private_history_until_settlement_then_cleans_only_its_stage() {
    let fixture = Fixture::new();
    let cancelled = DuplicateStage::create(&fixture.grant).unwrap();
    let live = DuplicateStage::create(&fixture.grant).unwrap();
    write_history(cancelled.wiring_directory(), b"cancelled");
    write_history(live.wiring_directory(), b"live");
    cancelled.revoke().unwrap();
    assert!(cancelled.wiring_directory().join(HISTORY).exists());
    cancelled.cleanup_after_settlement().unwrap();
    assert!(!cancelled.wiring_directory().exists());
    assert_eq!(
        fs::read(live.wiring_directory().join(HISTORY)).unwrap(),
        b"live"
    );
}

#[test]
fn cleanup_reclaims_owned_wiring_even_when_content_is_missing_or_replaced() {
    for replace in [false, true] {
        let fixture = Fixture::new();
        let stage = DuplicateStage::create(&fixture.grant).unwrap();
        write_history(stage.wiring_directory(), b"history");
        fs::remove_dir_all(stage.directory()).unwrap();
        if replace {
            fs::create_dir(stage.directory()).unwrap();
            fs::write(stage.directory().join("preserve"), b"foreign content").unwrap();
        }
        assert!(stage.cleanup_after_settlement().is_err());
        if replace {
            assert_eq!(
                fs::read(stage.directory().join("preserve")).unwrap(),
                b"foreign content"
            );
        }
        assert!(
            !stage.wiring_directory().exists(),
            "independently owned wiring still needs cleanup"
        );
    }
}

#[cfg(unix)]
#[test]
fn the_private_wiring_stage_is_hidden_and_owner_only() {
    use std::os::unix::fs::PermissionsExt;
    let fixture = Fixture::new();
    let stage = DuplicateStage::create(&fixture.grant).unwrap();
    assert!(stage
        .wiring_directory()
        .file_name()
        .unwrap()
        .to_string_lossy()
        .starts_with(".studio-duplicate-"));
    assert_eq!(
        stage
            .wiring_directory()
            .symlink_metadata()
            .unwrap()
            .permissions()
            .mode()
            & 0o777,
        0o700
    );
}

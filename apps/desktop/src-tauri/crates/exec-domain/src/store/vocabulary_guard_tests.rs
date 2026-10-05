//! "Goal" is the field of a Loop and nothing else. This guard scans live source
//! for the word and is enforced from P4, when the rename lands.

use std::fs;

use super::no_legacy_surface_tests::support::{collect_live_text_files, repository_root};

const LIVE_ROOTS: &[&str] = &[
    "apps/desktop/src-tauri/crates/exec-daemon/src",
    "apps/desktop/src-tauri/crates/exec-domain/src",
    "apps/desktop/ui",
    "packages/core/src",
    "scripts",
];

// Frozen history and unrelated English. The `loops.goal` field and the Loops UI
// labels are matched by the P4 allowlist when this guard is enabled.
const ALLOWED_PATHS: &[&str] = &[
    "store/migrations.rs",
    "store/migration_sql/",
    "store/migrations_v",
];
const ALLOWED_PHRASES: &[&str] = &["non-goal", "user goals"];

fn offenders() -> Vec<String> {
    let repository = repository_root();
    let mut found = Vec::new();
    for path in collect_live_text_files(&repository, LIVE_ROOTS) {
        let display = path.display().to_string();
        if ALLOWED_PATHS
            .iter()
            .any(|allowed| display.contains(allowed))
        {
            continue;
        }
        let text = fs::read_to_string(&path).unwrap_or_default().to_lowercase();
        for (index, line) in text.lines().enumerate() {
            let mut line = line.to_owned();
            for phrase in ALLOWED_PHRASES {
                line = line.replace(phrase, "");
            }
            if line.contains("goal") {
                found.push(format!("{display}:{}", index + 1));
            }
        }
    }
    found
}

#[test]
#[ignore = "enabled in P4"]
fn the_word_goal_is_confined_to_the_loop_field() {
    let found = offenders();
    assert!(
        found.is_empty(),
        "'goal' outside the Loop field:\n{}",
        found.join("\n")
    );
}

#[test]
fn the_vocabulary_scan_covers_live_source() {
    let repository = repository_root();
    assert!(!collect_live_text_files(&repository, LIVE_ROOTS).is_empty());
}

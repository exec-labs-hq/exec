//! "Goal" is the field of a Loop and nothing else. This guard scans live source
//! for the old entity vocabulary: any compound (`goals`, `goal_id`, `GoalRecord`,
//! `goalId`) and the capitalized word `Goal` outside the Loops screens, where it
//! is a label. The bare lowercase word is the field name and stays allowed.

use std::fs;

use super::no_legacy_surface_tests::support::{collect_live_text_files, repository_root};

const LIVE_ROOTS: &[&str] = &[
    "apps/desktop/src-tauri/crates/exec-daemon/src",
    "apps/desktop/src-tauri/crates/exec-domain/src",
    "apps/desktop/ui",
    "packages/core/src",
    "scripts",
];

// Frozen history and the guard itself.
const ALLOWED_PATHS: &[&str] = &[
    "store/migrations.rs",
    "store/migration_sql/",
    "store/migrations_v",
    "store/vocabulary_guard_tests.rs",
    "store/no_legacy_surface",
    // Regressions that pin a retired persisted shape or route on purpose.
    "workspace-tab/model/__tests__/saved-goal-tab.test.ts",
    "app/console/model/__tests__/route.test.ts",
    "features/memory/__tests__/model.test.ts",
];
// Loops screens label the field "Goal".
const LABEL_PATHS: &[&str] = &["ui/features/loops/"];
const ALLOWED_PHRASES: &[&str] = &["non-goal", "Non-goal", "user goals"];

/// The `goal` occurrences in `line` that are part of a longer word.
fn is_compound(line: &str) -> bool {
    let lower = line.to_lowercase();
    let bytes = lower.as_bytes();
    lower.match_indices("goal").any(|(start, _)| {
        let before = start.checked_sub(1).and_then(|i| bytes.get(i)).copied();
        let after = bytes.get(start + 4).copied();
        let word = |b: u8| b.is_ascii_alphanumeric() || b == b'_';
        before.is_some_and(word) || after.is_some_and(word)
    })
}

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
        let label_file = LABEL_PATHS.iter().any(|allowed| display.contains(allowed));
        let text = fs::read_to_string(&path).unwrap_or_default();
        for (index, line) in text.lines().enumerate() {
            let mut line = line.to_owned();
            for phrase in ALLOWED_PHRASES {
                line = line.replace(phrase, "");
            }
            // Camel-case compounds such as `GoalRecord` or `goalId` keep their
            // capital after the word, so check the original case as well.
            let capitalized = !label_file && line.contains("Goal");
            if is_compound(&line) || capitalized {
                found.push(format!("{display}:{}", index + 1));
            }
        }
    }
    found
}

#[test]
fn the_word_goal_is_confined_to_the_loop_field() {
    let found = offenders();
    assert!(
        found.is_empty(),
        "old 'goal' vocabulary outside the Loop field:\n{}",
        found.join("\n")
    );
}

#[test]
fn the_scan_tells_a_field_from_a_compound() {
    assert!(!is_compound("pub goal: String,"));
    assert!(!is_compound("SELECT lp.goal FROM loops AS lp"));
    assert!(is_compound("let goal_id = 1;"));
    assert!(is_compound("struct GoalRecord;"));
    assert!(is_compound("FROM goals"));
    assert!(is_compound("params.goalId"));
}

#[test]
fn the_vocabulary_scan_covers_live_source() {
    let repository = repository_root();
    assert!(!collect_live_text_files(&repository, LIVE_ROOTS).is_empty());
}

#![allow(clippy::unwrap_used, clippy::expect_used)]

use super::titles::DERIVED_TITLE_LIMIT;
use super::types::ConversationCursor;
use super::*;
use unicode_segmentation::UnicodeSegmentation;

/// Titles are budgeted in user-perceived characters, ellipsis included.
fn title_length(title: &str) -> usize {
    title.graphemes(true).count()
}

#[test]
fn a_short_task_becomes_its_own_title() {
    assert_eq!(
        derive_conversation_title("Fix request admission"),
        Some("Fix request admission".to_string())
    );
}

#[test]
fn whitespace_and_control_characters_collapse() {
    assert_eq!(
        derive_conversation_title("  Fix\n\trequest\u{0007} admission  "),
        Some("Fix request admission".to_string())
    );
}

#[test]
fn an_empty_task_derives_no_title() {
    assert_eq!(derive_conversation_title("   \n\t "), None);
    assert_eq!(derive_conversation_title(""), None);
}

#[test]
fn a_long_task_is_bounded_and_breaks_on_a_word() {
    let title = derive_conversation_title(
            "Investigate why the durable transcript ledger keeps reporting a stale working state after a crash",
        )
        .unwrap();
    assert!(title_length(&title) <= DERIVED_TITLE_LIMIT, "{title}");
    assert!(title.ends_with('\u{2026}'));
    assert!(!title.contains("  "));
    assert!(title.starts_with("Investigate why the durable transcript ledger"));
}

#[test]
fn truncation_cuts_on_grapheme_clusters_and_keeps_whole_emoji() {
    // A run of family emoji forces a cut inside a joined sequence.
    let family = "\u{1F469}\u{200D}\u{1F469}\u{200D}\u{1F467}\u{200D}\u{1F466}";
    let title = derive_conversation_title(&family.repeat(20)).unwrap();
    let body = title.trim_end_matches('\u{2026}');
    assert!(!body.ends_with('\u{200D}'), "{title}");
    assert_eq!(
        body.matches(family).count(),
        body.graphemes(true).count(),
        "every retained family emoji is whole"
    );

    // Flags are pairs of regional indicators. A cut keeps whole flags and
    // drops only an unpaired half, never the flags before it.
    let title = derive_conversation_title(&"\u{1F1EF}\u{1F1F5}".repeat(80)).unwrap();
    let body = title.trim_end_matches('\u{2026}');
    assert_eq!(
        body.matches('\u{1F1EF}').count(),
        body.matches('\u{1F1F5}').count(),
        "no half flag survives truncation"
    );
    assert_eq!(body.graphemes(true).count(), DERIVED_TITLE_LIMIT - 1);

    let title = derive_conversation_title(&"e\u{0301}".repeat(80)).unwrap();
    let body = title.trim_end_matches('\u{2026}');
    assert!(
        body.ends_with('\u{0301}'),
        "a combining mark stays with the letter it modifies"
    );
    assert_eq!(body.graphemes(true).count(), DERIVED_TITLE_LIMIT - 1);
}

#[test]
fn a_single_long_word_is_cut_within_the_declared_budget() {
    let title = derive_conversation_title(&"a".repeat(400)).unwrap();
    assert_eq!(title_length(&title), DERIVED_TITLE_LIMIT);
    assert!(title.ends_with('\u{2026}'));
}

#[test]
fn cursors_round_trip_and_reject_malformed_input() {
    let cursor = ConversationCursor {
        updated_at: 1_762_000_000,
        conversation_id: "conversation-1".into(),
    };
    assert_eq!(
        ConversationCursor::decode(&cursor.encode()).unwrap(),
        cursor
    );
    for malformed in ["", "v0:1:a", "v1:notanumber:a", "v1:1:", "v1:1"] {
        assert!(
            ConversationCursor::decode(malformed).is_err(),
            "{malformed} must be rejected"
        );
    }
}

#[test]
fn activity_is_derived_from_durable_evidence() {
    assert_eq!(
        conversation_activity("working", "active", true),
        ConversationListActivity::Working
    );
    assert_eq!(
        conversation_activity("waiting", "active", true),
        ConversationListActivity::NeedsAttention,
        "a real approval or question must reach the workspace as needs input"
    );
    // A crash leaves `working` behind with no open turn. The row must not
    // claim work that no process is doing.
    assert_eq!(
        conversation_activity("working", "active", false),
        ConversationListActivity::Idle
    );
    assert_eq!(
        conversation_activity("creating", "active", false),
        ConversationListActivity::Preparing
    );
    assert_eq!(
        conversation_activity("failed", "active", false),
        ConversationListActivity::NeedsAttention
    );
    assert_eq!(
        conversation_activity("ready", "quarantined", true),
        ConversationListActivity::NeedsAttention
    );
    assert_eq!(
        conversation_activity("idle", "active", false),
        ConversationListActivity::Idle
    );
}

#[test]
fn current_epoch_session_lookup_ignores_history_order_and_restore_selection() {
    let store = crate::store::tests::store_with_conversation();

    let items = store
        .conversation_list_items_for_sessions("user-1", "thread-1", &["conversation-1".into()])
        .unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].conversation_id, "conversation-1");
    assert!(
        !items[0].is_active,
        "the restore pointer is intentionally independent from Host liveness"
    );

    assert!(store
        .conversation_list_items_for_sessions(
            "another-user",
            "thread-1",
            &["conversation-1".into()],
        )
        .unwrap()
        .is_empty());
    assert!(store
        .conversation_list_items_for_sessions(
            "user-1",
            "another-thread",
            &["conversation-1".into()],
        )
        .unwrap()
        .is_empty());
}

#[test]
fn attachment_headers_are_stripped_and_pasted_placeholders_derive_from_real_content() {
    assert_eq!(
        derive_conversation_title("Attached 1 file:\nPasted text.txt"),
        None,
        "a bare pasted placeholder has no title words of its own"
    );
    assert_eq!(
        derive_conversation_title("Attached 1 file: Pasted text.txt"),
        None
    );
    assert_eq!(
        derive_conversation_title(
            "Attached 1 file:\nPasted text.txt\n\nAudit the payment retry backoff logic"
        ),
        Some("Audit the payment retry backoff logic".to_string())
    );
    assert_eq!(
        derive_conversation_title(
            "Attached 1 file:\nPasted text.txt:\nRefactor the orchestration sidebar session rows"
        ),
        Some("Refactor the orchestration sidebar session rows".to_string())
    );
    assert_eq!(
        derive_conversation_title("Attached 1 file:\n/Users/dev/project/architecture.md"),
        Some("architecture.md".to_string())
    );
}

#[test]
fn healing_upgrades_four_word_truncated_thread_titles_from_conversation_title() {
    let store = crate::store::tests::store_with_conversation();
    {
        let connection = store.lock_connection().unwrap();
        connection
            .execute(
                "UPDATE threads SET title = 'Artifact QA. Create a' WHERE id = 'thread-1'",
                [],
            )
            .unwrap();
        connection
            .execute(
                "UPDATE conversations SET title = 'Artifact QA. Create a complete markdown report…' \
                 WHERE id = 'conversation-1'",
                [],
            )
            .unwrap();
        heal_attached_placeholder_titles(&connection).unwrap();
        let healed_thread_title: String = connection
            .query_row(
                "SELECT title FROM threads WHERE id = 'thread-1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(
            healed_thread_title,
            "Artifact QA. Create a complete markdown report…"
        );
    }
}

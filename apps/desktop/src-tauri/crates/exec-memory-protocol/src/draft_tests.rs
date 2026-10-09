use super::*;

fn raw(title: &str, lines: &[&str]) -> RawDraft {
    RawDraft {
        title: title.into(),
        lines: lines.iter().map(|s| s.to_string()).collect(),
        labels: vec![],
        applies_when: None,
        refs: vec![],
        scope_kind: MemoryScopeKind::Project,
        scope_id: Some("proj_a".into()),
    }
}

#[test]
fn tidies_whitespace_labels_and_refs() {
    let mut r = raw(
        "  Use   pnpm,\nnot npm ",
        &["  Use pnpm.  ", "", "Run `pnpm install`."],
    );
    r.labels = vec![
        "PNPM".into(),
        "Install Steps!".into(),
        "pnpm".into(),
        "!!!".into(),
    ];
    r.applies_when = Some("  when   setting up ".into());
    r.refs = vec!["package.json".into(), "package.json".into(), " ".into()];
    let d = MemoryDraft::tidy(r).unwrap();
    assert_eq!(d.title, "Use pnpm, not npm");
    assert_eq!(d.lines, vec!["Use pnpm.", "Run `pnpm install`."]);
    assert_eq!(d.labels, vec!["install-steps", "pnpm"]);
    assert_eq!(d.applies_when.as_deref(), Some("when setting up"));
    assert_eq!(d.refs, vec!["package.json"]);
    assert_eq!(d.body(), "Use pnpm.\nRun `pnpm install`.");
}

#[test]
fn rejects_bad_shapes_with_a_fixable_message() {
    assert!(MemoryDraft::tidy(raw("", &["x"]))
        .unwrap_err()
        .contains("title"));
    assert!(MemoryDraft::tidy(raw(&"t".repeat(81), &["x"]))
        .unwrap_err()
        .contains("80"));
    assert!(MemoryDraft::tidy(raw("t", &[]))
        .unwrap_err()
        .contains("line"));
    let many: Vec<&str> = vec!["a"; 13];
    assert!(MemoryDraft::tidy(raw("t", &many))
        .unwrap_err()
        .contains("12"));
    let mut r = raw("t", &["x"]);
    r.labels = (0..5).map(|i| format!("label{i}")).collect();
    assert!(MemoryDraft::tidy(r).unwrap_err().contains("labels"));
}

#[test]
fn splits_a_long_paragraph_on_sentence_boundaries() {
    let sentence = format!("{}.", "word ".repeat(30).trim());
    let paragraph = format!("{sentence} {sentence} {sentence}");
    let d = MemoryDraft::tidy(raw("t", &[&paragraph])).unwrap();
    assert!(d.lines.len() >= 2);
    assert!(d.lines.iter().all(|l| l.chars().count() <= LINE_MAX));
}

#[test]
fn a_single_oversized_sentence_is_refused() {
    let huge = "word ".repeat(80);
    assert!(MemoryDraft::tidy(raw("t", &[huge.trim()]))
        .unwrap_err()
        .contains("sentence"));
}

#[test]
fn slugs_match_the_grammar() {
    assert_eq!(slugify_label("  Video Editing  "), "video-editing");
    assert_eq!(slugify_label("---"), "");
    assert_eq!(slugify_label(&"a".repeat(50)).len(), LABEL_MAX);
}

#[test]
fn keeps_diagram_spacing_inside_a_fence() {
    let d = MemoryDraft::tidy(raw(
        "Run build before test",
        &[
            "- **Do:** Build first.",
            "```",
            "[build] --> [test]",
            "   |",
            "   v  ok",
            "```",
        ],
    ))
    .unwrap();
    assert_eq!(d.lines[3], "   |");
    assert_eq!(d.lines[4], "   v  ok");
}

#[test]
fn rejects_an_unclosed_fence() {
    assert!(MemoryDraft::tidy(raw("Title", &["```", "a  b"])).is_err());
}

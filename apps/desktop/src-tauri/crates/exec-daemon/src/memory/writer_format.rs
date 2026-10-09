//! Compatibility formatting for recognized writer sections only.

/// Normalize the old writer's complete Do/Why/Check template. Unrecognized
/// text, code examples, and partially structured lessons retain their bytes.
pub(super) fn normalize(lines: Vec<String>) -> Vec<String> {
    if lines.iter().any(|line| line.contains(['\n', '\r'])) {
        return lines;
    }
    let nonblank = lines
        .iter()
        .filter(|line| !line.trim().is_empty())
        .collect::<Vec<_>>();
    let Some((check, preceding)) = nonblank.split_last() else {
        return lines;
    };
    let Some((why, actions)) = preceding.split_last() else {
        return lines;
    };
    let Some(check) = section(check, "Check") else {
        return lines;
    };
    let Some(why) = section(why, "Why") else {
        return lines;
    };
    let actions = actions
        .iter()
        .map(|line| section(line, "Do"))
        .collect::<Option<Vec<_>>>();
    let Some(actions) = actions.filter(|actions| !actions.is_empty()) else {
        return lines;
    };
    let mut formatted = vec!["### Do".into()];
    formatted.extend(
        actions
            .iter()
            .enumerate()
            .map(|(index, action)| format!("{}. {action}", index + 1)),
    );
    formatted.extend([
        "### Why".into(),
        why.into(),
        "### Check".into(),
        check.into(),
    ]);
    formatted
}

fn section<'a>(line: &'a str, name: &str) -> Option<&'a str> {
    let line = line.trim();
    let line = line.strip_prefix("- ").unwrap_or(line);
    let text = line.strip_prefix(&format!("**{name}:**"))?.trim();
    (!text.is_empty() && !text.contains("```")).then_some(text)
}

#[cfg(test)]
mod tests {
    use crate::memory::{writer_output::parse_output, writer_prompt::build_prompt};
    use serde_json::json;

    fn parse(lines: &[&str]) -> Vec<String> {
        let story = json!({"scope_kind":"project","scope_id":"p1","events":[{"id":"e1"}]});
        let answer = json!({
            "lesson":{"title":"Verify the current entry points","lines":lines,
                "labels":["build","testing"],"applies_when":"before changing a request"},
            "evidence_event_ids":["e1"],"decision":null,"reason":"Reusable procedure"
        });
        parse_output(&serde_json::to_vec(&answer).unwrap(), &story, "pi")
            .unwrap()
            .lesson
            .unwrap()
            .lines
    }

    #[test]
    fn repeated_structured_actions_become_one_numbered_section() {
        assert_eq!(
            parse(&[
                "- **Do:** Find the current request definition.",
                "- **Do:** Update both consumers.",
                "- **Do:** Run the affected tests.",
                "- **Why:** The recorded build exposed a missing match arm.",
                "- **Check:** Confirm the build passes.",
            ]),
            [
                "### Do",
                "1. Find the current request definition.",
                "2. Update both consumers.",
                "3. Run the affected tests.",
                "### Why",
                "The recorded build exposed a missing match arm.",
                "### Check",
                "Confirm the build passes.",
            ]
        );
    }

    #[test]
    fn canonical_sections_survive_the_shared_draft_cleanup() {
        let lines = parse(&[
            "- **Do:** Find the current entry point.",
            "- **Do:** Update its consumers.",
            "- **Do:** Test the changed behavior.",
            "- **Why:** The historical build failed.",
            "- **Check:** Verify a clean current build.",
        ]);
        let draft = exec_memory_protocol::MemoryDraft::tidy(exec_memory_protocol::RawDraft {
            title: "Verify current consumers".into(),
            lines: lines.clone(),
            labels: vec!["build".into(), "testing".into()],
            applies_when: None,
            refs: vec![],
            scope_kind: exec_memory_protocol::MemoryScopeKind::Project,
            scope_id: Some("p1".into()),
        })
        .unwrap();
        assert_eq!(draft.lines, lines);
        assert_eq!(draft.body().matches("### Do").count(), 1);
        assert!(draft
            .body()
            .contains("3. Test the changed behavior.\n### Why\n"));
    }

    #[test]
    fn arbitrary_or_partially_structured_text_is_preserved() {
        for lines in [
            vec!["Run test.", "Keep the useful context."],
            vec!["- **Do:** Update the code.", "An unstructured explanation."],
            vec![
                "- **Do:** Preserve this example.",
                "```",
                "- **Do:** literal",
                "```",
                "- **Why:** Example",
                "- **Check:** Test",
            ],
            vec![
                "### Do",
                "1. Run the tests.",
                "### Why",
                "Observed failure.",
                "### Check",
                "Confirm success.",
            ],
        ] {
            assert_eq!(parse(&lines), lines);
        }
    }

    #[test]
    fn writer_requests_clear_sections_and_qualified_historical_evidence() {
        let prompt = build_prompt(&json!({"events":[]}), None).unwrap();
        for required in [
            "### Do",
            "### Why",
            "### Check",
            "numbered",
            "nonblank",
            "historical",
            "user statements",
            "tool results",
            "specific to this lesson",
            "true of any task",
            "decided the lesson",
            "verified",
        ] {
            assert!(
                prompt.contains(required),
                "Missing writer instruction: {required}"
            );
        }
        assert!(!prompt.contains("rediscover current entry points"));
        assert!(!prompt.contains("check the project's current instructions before editing"));
        assert!(!prompt.contains("each a markdown bullet"));
        assert!(!prompt.contains("add a small ASCII diagram"));
    }
}

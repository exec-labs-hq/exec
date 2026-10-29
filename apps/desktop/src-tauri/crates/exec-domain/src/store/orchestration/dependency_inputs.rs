//! The results a dependent starts with, frozen on its worker row.
//!
//! The column holds at most [`COLUMN_MAX_CHARS`] characters, and JSON escaping
//! can make text longer than it was. So the stored form is made to fit by
//! trimming the longest result, rather than by trusting the character limits
//! of the dispatcher alone.

use serde_json::json;

use crate::orchestration::dispatcher::DependencyInput;
use crate::orchestration::role_snapshot::sha256_hex;

/// The column's `CHECK(length(...))`.
const COLUMN_MAX_CHARS: usize = 12_288;

/// The stored text of `inputs` and its hash, or `None` when there are none.
pub(super) fn encode(inputs: &[DependencyInput]) -> (String, Option<String>) {
    if inputs.is_empty() {
        return ("[]".to_string(), None);
    }
    let mut texts: Vec<String> = inputs.iter().map(|i| i.result_text.clone()).collect();
    loop {
        let rendered = render(inputs, &texts);
        if rendered.chars().count() <= COLUMN_MAX_CHARS {
            let hash = sha256_hex(&rendered);
            return (rendered, Some(hash));
        }
        // Trim the longest result by a tenth, which always shrinks it and ends.
        if let Some(longest) = texts.iter_mut().max_by_key(|t| t.chars().count()) {
            let keep = longest.chars().count() * 9 / 10;
            *longest = longest.chars().take(keep).collect();
        }
    }
}

fn render(inputs: &[DependencyInput], texts: &[String]) -> String {
    let entries: Vec<_> = inputs
        .iter()
        .zip(texts)
        .map(|(input, text)| {
            json!({
                "name": input.path,
                "outcome": "ok",
                "text": text,
                "reportId": input.report.as_ref().map(|report| report.id.as_str()),
                "reportChars": input.report.as_ref().map(|report| report.chars),
                "worktreePath": input.worktree_path,
                "resultCommitSha": input.result_commit_sha,
                "artifacts": input.artifacts,
            })
        })
        .collect();
    serde_json::Value::Array(entries).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input(path: &str, text: &str) -> DependencyInput {
        DependencyInput {
            path: path.into(),
            result_text: text.into(),
            report: None,
            worktree_path: None,
            result_commit_sha: Some("a".repeat(40)),
            artifacts: vec!["bench/out.json".into()],
        }
    }

    #[test]
    fn nothing_to_pass_on_stores_an_empty_list_and_no_hash() {
        assert_eq!(encode(&[]), ("[]".to_string(), None));
    }

    #[test]
    fn inputs_are_stored_as_they_were_with_a_hash_of_the_stored_text() {
        let (text, hash) = encode(&[input("/root/a", "Done."), input("/root/b", "Also done.")]);
        let parsed: serde_json::Value = serde_json::from_str(&text).unwrap();
        assert_eq!(parsed[0]["name"], "/root/a");
        assert_eq!(parsed[1]["text"], "Also done.");
        assert_eq!(parsed[0]["outcome"], "ok");
        assert_eq!(hash, Some(sha256_hex(&text)));
        assert_eq!(
            encode(&[input("/root/a", "Done."), input("/root/b", "Also done.")]).0,
            text
        );
    }

    #[test]
    fn text_that_grows_when_escaped_is_trimmed_until_it_fits_the_column() {
        let heavy = "\n\"".repeat(4000);
        let (text, _) = encode(&[input("/root/a", &heavy), input("/root/b", &heavy)]);
        assert!(
            text.chars().count() <= COLUMN_MAX_CHARS,
            "{}",
            text.chars().count()
        );
        let parsed: serde_json::Value = serde_json::from_str(&text).unwrap();
        assert!(
            !parsed[0]["text"].as_str().unwrap().is_empty(),
            "trimmed, not dropped"
        );
    }
}

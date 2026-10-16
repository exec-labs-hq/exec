//! Which artifacts changed since a moment: the source for the card at the end of an agent turn.
use exec_domain::reliability::ServiceError;

use super::files::{ArtifactGrant, Root};
use super::model::ArtifactRow;
use super::operations::list_artifacts;

fn updated_since(stamp: Option<&str>, since_unix_secs: i64) -> bool {
    stamp
        .and_then(|value| chrono::DateTime::parse_from_rfc3339(value).ok())
        .is_some_and(|time| time.timestamp() >= since_unix_secs)
}

/// Saved artifacts and drafts with content, written to at or after `since_unix_secs`.
/// An artifact that was only created, or whose folder is unreadable, is not worth a card.
pub(crate) fn changed_since(
    grant: &ArtifactGrant,
    since_unix_secs: i64,
) -> Result<Vec<ArtifactRow>, ServiceError> {
    let mut rows = Vec::new();
    for root in [Root::Saved, Root::Drafts] {
        rows.extend(list_artifacts(grant, root)?.into_iter().filter(|row| {
            !row.missing
                && row.current_version > 0
                && updated_since(row.updated_at.as_deref(), since_unix_secs)
        }));
    }
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::artifacts::operations::{create_artifact, write_artifact_files};
    use crate::artifacts::operations_write::EditRequest;
    use crate::artifacts::test_support::{files, grant};

    fn write(grant: &ArtifactGrant, root: Root, slug: &str) {
        let writes = files(&[("index.html", "<h1>x</h1>")]);
        write_artifact_files(
            grant,
            root,
            slug,
            &EditRequest {
                writes: &writes,
                deletes: &[],
                summary: None,
                title: None,
            },
        )
        .unwrap();
    }

    #[test]
    fn only_written_artifacts_changed_since_the_moment_are_returned_from_both_places() {
        let (_, grant) = grant("recent");
        let saved = create_artifact(&grant, Root::Saved, "Saved one").unwrap();
        let draft = create_artifact(&grant, Root::Drafts, "Draft one").unwrap();
        create_artifact(&grant, Root::Drafts, "Never written").unwrap();
        write(&grant, Root::Saved, &saved.slug);
        write(&grant, Root::Drafts, &draft.slug);

        let rows = changed_since(&grant, 0).unwrap();
        let mut titles: Vec<_> = rows
            .iter()
            .map(|row| (row.title.as_str(), row.draft))
            .collect();
        titles.sort_unstable();
        assert_eq!(titles, [("Draft one", true), ("Saved one", false)]);

        assert!(changed_since(&grant, chrono::Utc::now().timestamp() + 3600)
            .unwrap()
            .is_empty());
    }

    #[test]
    fn an_unreadable_timestamp_is_never_treated_as_recent() {
        assert!(!updated_since(None, 0));
        assert!(!updated_since(Some("yesterday"), 0));
        assert!(updated_since(Some("2026-01-01T00:00:00+00:00"), 0));
    }
}

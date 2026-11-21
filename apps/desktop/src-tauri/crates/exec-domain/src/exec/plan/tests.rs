//! Parser tests: shared fixtures plus targeted rules.
//!
//! The fixtures in `fixtures/` are also run through the Python planning driver
//! (`orchestration::skills` tests), so both implementations agree.

use std::fs;
use std::path::{Path, PathBuf};

use super::*;

const FOLDER: &str = "EXE-42-fixture";

fn fixture_dir(kind: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("src/exec/plan/fixtures")
        .join(kind)
}

/// `(case, file name, content)` for every fixture. The case and file name are
/// separated by `--` in the fixture name.
fn fixtures(kind: &str) -> Vec<(String, String, String)> {
    let mut found = Vec::new();
    for entry in fs::read_dir(fixture_dir(kind)).unwrap() {
        let path = entry.unwrap().path();
        let name = path.file_name().unwrap().to_str().unwrap().to_string();
        let (case, file) = name.split_once("--").expect("fixture name is case--file");
        found.push((
            case.to_string(),
            file.to_string(),
            fs::read_to_string(&path).unwrap(),
        ));
    }
    found.sort();
    found
}

/// Split the `<!-- expect: code -->` first line from an invalid fixture.
fn split_expectation(text: &str) -> (&str, &str) {
    let (first, rest) = text.split_once('\n').expect("fixture has an expect line");
    let code = first
        .strip_prefix("<!-- expect: ")
        .and_then(|rest| rest.strip_suffix(" -->"))
        .expect("first line is an expect comment");
    (code, rest)
}

#[test]
fn every_valid_fixture_parses() {
    let cases = fixtures("valid");
    assert!(cases.len() >= 10);
    for (case, file, text) in cases {
        PlanDocument::parse(FOLDER, &file, &text)
            .unwrap_or_else(|error| panic!("{case}: {} {error}", error.code.as_str()));
    }
}

#[test]
fn every_invalid_fixture_reports_its_expected_code() {
    let cases = fixtures("invalid");
    assert!(cases.len() >= 18);
    for (case, file, text) in cases {
        let (expected, body) = split_expectation(&text);
        let error = PlanDocument::parse(FOLDER, &file, body)
            .expect_err(&format!("{case} should be invalid"));
        assert_eq!(error.code.as_str(), expected, "{case}");
    }
}

fn valid(case: &str) -> String {
    fixtures("valid")
        .into_iter()
        .find(|(name, _, _)| name == case)
        .unwrap()
        .2
}

#[test]
fn lanes_come_from_the_plan_status() {
    for (case, lane) in [
        ("feature-drafting", PlanStatus::Drafting),
        ("feature-planned", PlanStatus::Planned),
        ("feature-approved", PlanStatus::Approved),
        ("feature-building", PlanStatus::Building),
        ("feature-reviewing", PlanStatus::Reviewing),
        ("feature-done", PlanStatus::Done),
    ] {
        let parsed = PlanDocument::parse(FOLDER, "plan.md", &valid(case));
        assert_eq!(derive_lane(&parsed), (lane, None), "{case}");
    }
}

#[test]
fn an_invalid_plan_stays_in_drafting_with_a_reason() {
    let parsed = PlanDocument::parse(FOLDER, "plan.md", "# not a plan\n");
    let (lane, error) = derive_lane(&parsed);
    assert_eq!(lane, PlanStatus::Drafting);
    assert_eq!(error.unwrap().code, PlanErrorCode::HeaderDelimiter);
}

#[test]
fn any_note_starting_with_a_quote_marker_is_valid() {
    let parsed = PlanDocument::parse(FOLDER, "plan.md", &valid("human-note")).unwrap();
    let Meta::Plan(header) = parsed.meta else {
        panic!("plan header")
    };
    assert_eq!(header.note, "> approved by hand, ship it");
}

#[test]
fn checklist_counts_done_items() {
    let parsed = PlanDocument::parse(FOLDER, "plan.md", &valid("feature-building")).unwrap();
    let list = parsed.checklist.unwrap();
    assert_eq!((list.done_count(), list.total()), (1, 3));
    assert_eq!(list.items[0].id(), "C1");
}

#[test]
fn checklist_ends_at_the_next_section() {
    let text = valid("checklist-gaps-then-section");
    let list = parse_checklist(&text).unwrap().unwrap();
    let ids: Vec<_> = list.items.iter().map(ChecklistItem::id).collect();
    assert_eq!(ids, ["C1", "C3", "C99"]);
}

#[test]
fn crlf_files_parse_like_lf_files() {
    let parsed = PlanDocument::parse(FOLDER, "plan.md", &valid("crlf")).unwrap();
    assert_eq!(parsed.checklist.unwrap().total(), 2);
}

#[test]
fn request_has_no_header_and_no_checklist() {
    let parsed = PlanDocument::parse(FOLDER, "request.md", "anything\n").unwrap();
    assert_eq!(parsed.meta, Meta::Request);
    assert!(parsed.checklist.is_none());
}

#[test]
fn folder_names_follow_the_grammar() {
    assert_eq!(parse_folder_name("EXE-42-port-config"), Ok("EXE-42"));
    assert_eq!(parse_folder_name("EXE-123456789-a"), Ok("EXE-123456789"));
    for bad in [
        "EXE-0-x",
        "EXE-042-x",
        "EXE-1234567890-x",
        "EXE-42",
        "EXE-42-",
        "EXE-42-Upper",
        "EXE-42-a_b",
        "exe-42-x",
        "EXE-42-../x",
    ] {
        assert!(parse_folder_name(bad).is_err(), "{bad}");
    }
    let long = format!("EXE-1-{}", "a".repeat(41));
    assert!(parse_folder_name(&long).is_err());
    assert!(parse_folder_name(&format!("EXE-1-{}", "a".repeat(40))).is_ok());
}

#[test]
fn file_names_follow_the_grammar() {
    assert_eq!(parse_file_name("plan.md"), Ok(FileKind::Plan));
    assert_eq!(parse_file_name("request.md"), Ok(FileKind::Request));
    assert_eq!(parse_file_name("decision-x.md"), Ok(FileKind::Decision));
    assert_eq!(
        parse_file_name("technical-prd-01-port-config.md"),
        Ok(FileKind::TechnicalPrd {
            number: "01".to_string()
        })
    );
    assert_eq!(
        parse_file_name("design-prd-12-ui.md"),
        Ok(FileKind::DesignPrd {
            number: "12".to_string()
        })
    );
    for bad in [
        "notes.md",
        "plan.txt",
        "plan.md.bak",
        "technical-prd-1-x.md",
        "technical-prd-001-x.md",
        "technical-prd-01-.md",
        "technical-prd-01.md",
        "design-prd-ab-x.md",
        "decision-.md",
        "decision-A.md",
        "../plan.md",
        "sub/plan.md",
        "Plan.md",
    ] {
        assert!(parse_file_name(bad).is_err(), "{bad}");
    }
}

#[test]
fn a_bad_folder_or_file_name_is_refused_before_parsing() {
    let text = valid("feature-planned");
    assert_eq!(
        PlanDocument::parse("EXE-42", "plan.md", &text)
            .unwrap_err()
            .code,
        PlanErrorCode::FolderName
    );
    assert_eq!(
        PlanDocument::parse(FOLDER, "notes.md", &text)
            .unwrap_err()
            .code,
        PlanErrorCode::FileName
    );
}

#[test]
fn title_and_summary_limits_are_exact() {
    let make = |title: &str, summary: &str| {
        valid("feature-planned")
            .replace("Websocket port follows the dev server port", title)
            .replace(
                "One port source shared by dev server and websocket",
                summary,
            )
    };
    let ok = make(&"t".repeat(80), &"s".repeat(140));
    assert!(PlanDocument::parse(FOLDER, "plan.md", &ok).is_ok());
    let multibyte = make(&"é".repeat(80), "ok");
    assert!(PlanDocument::parse(FOLDER, "plan.md", &multibyte).is_ok());
    let long = make(&"t".repeat(81), "ok");
    assert_eq!(
        PlanDocument::parse(FOLDER, "plan.md", &long)
            .unwrap_err()
            .code,
        PlanErrorCode::BadTitle
    );
}

#[test]
fn errors_explain_themselves_without_file_content() {
    let error = PlanDocument::parse(
        FOLDER,
        "plan.md",
        &valid("feature-planned").replace("planned", "shipped"),
    )
    .unwrap_err();
    assert_eq!(error.reason(), "The status is not allowed (line 5)");
}

#[test]
fn every_error_code_has_a_distinct_wire_name() {
    use std::collections::HashSet;
    let codes = [
        PlanErrorCode::FolderName,
        PlanErrorCode::FileName,
        PlanErrorCode::HeaderDelimiter,
        PlanErrorCode::FieldOrder,
        PlanErrorCode::BadSchema,
        PlanErrorCode::BadId,
        PlanErrorCode::IdMismatch,
        PlanErrorCode::BadKind,
        PlanErrorCode::KindMismatch,
        PlanErrorCode::BadStatus,
        PlanErrorCode::BadTitle,
        PlanErrorCode::BadSummary,
        PlanErrorCode::BadUpdated,
        PlanErrorCode::MissingBlankLine,
        PlanErrorCode::BadNote,
        PlanErrorCode::ChecklistMissing,
        PlanErrorCode::ChecklistDuplicate,
        PlanErrorCode::ChecklistMarker,
        PlanErrorCode::ChecklistItem,
        PlanErrorCode::ChecklistIds,
        PlanErrorCode::ChecklistCount,
        PlanErrorCode::ChecklistForbidden,
        PlanErrorCode::PlanMissing,
        PlanErrorCode::FileUnreadable,
    ];
    let names: HashSet<_> = codes.iter().map(|code| code.as_str()).collect();
    assert_eq!(names.len(), codes.len());
    assert!(codes
        .iter()
        .all(|code| !code.message().contains('\u{2014}')));
}

//! Ordinary Task files: listed with no Run, paged, never attributed to a worker.
use super::personal_manifest_tests::thread_of;
use super::personal_open_tests::{chat_without_run, declared, list, open};
use super::personal_receipt_tests::fixture;

fn page(
    f: &super::personal_receipt_tests::Fixture,
    thread: &str,
    cursor: Option<&str>,
) -> serde_json::Value {
    serde_json::to_value(
        f.tasks
            .list_personal_resources(
                &f.tree.store,
                "user-1",
                thread,
                crate::store::orchestration::message_fixture::NOW + 1,
                cursor,
                64,
            )
            .unwrap(),
    )
    .unwrap()
}

#[test]
fn a_direct_chat_without_a_run_lists_and_opens_its_ordinary_outputs() {
    let f = fixture();
    let (thread, folder) = chat_without_run(&f);
    std::fs::create_dir_all(folder.join("out")).unwrap();
    std::fs::create_dir_all(folder.join(".exec")).unwrap();
    for (name, body) in [
        ("report.md", "# Done"),
        ("out/data.csv", "a,b"),
        ("tool.py", "print(1)"),
        (".env", "SECRET=1"),
        (".exec/state.json", "{}"),
        ("key.pem", "-----"),
    ] {
        std::fs::write(folder.join(name), body).unwrap();
    }
    let listed = list(&f, "user-1", &thread).unwrap();
    let titles: Vec<_> = listed["resources"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item["title"].as_str().unwrap())
        .collect();
    assert_eq!(titles, ["data.csv", "report.md", "tool.py"]);
    assert!(listed["resources"]
        .as_array()
        .unwrap()
        .iter()
        .all(|item| item["claim"].is_null()));
    assert_eq!(listed["resources"][1]["kind"], "document");
    assert!(!listed
        .to_string()
        .contains(&folder.to_string_lossy().to_string()));
    let id = listed["resources"][1]["resourceId"].as_str().unwrap();
    let opened = open(&f, &thread, id, None).unwrap();
    assert_eq!(opened["admission"]["content"], "# Done");
    assert!(opened["claim"].is_null());
}

#[test]
fn pages_are_bounded_stable_and_never_drop_files_silently() {
    let f = fixture();
    let (thread, folder) = chat_without_run(&f);
    for index in 0..70 {
        std::fs::write(folder.join(format!("f{index:03}.txt")), "x").unwrap();
    }
    let first = page(&f, &thread, None);
    assert_eq!(first["resources"].as_array().unwrap().len(), 64);
    let cursor = first["nextCursor"].as_str().unwrap().to_string();
    let second = page(&f, &thread, Some(&cursor));
    assert_eq!(second["resources"].as_array().unwrap().len(), 6);
    assert!(second["nextCursor"].is_null());
    let mut ids: Vec<_> = first["resources"]
        .as_array()
        .unwrap()
        .iter()
        .chain(second["resources"].as_array().unwrap())
        .map(|item| item["resourceId"].as_str().unwrap().to_string())
        .collect();
    ids.sort();
    ids.dedup();
    assert_eq!(ids.len(), 70);
    let bad =
        f.tasks
            .list_personal_resources(&f.tree.store, "user-1", &thread, 0, Some("../x"), 64);
    assert_eq!(bad.unwrap_err().code, "invalid_input");
}

#[test]
fn an_ordinary_file_id_is_scoped_to_its_chat_and_account() {
    let f = fixture();
    let (thread, folder) = chat_without_run(&f);
    std::fs::write(folder.join("notes.md"), "mine").unwrap();
    let id = list(&f, "user-1", &thread).unwrap()["resources"][0]["resourceId"]
        .as_str()
        .unwrap()
        .to_string();
    let (other, other_folder) = chat_without_run(&f);
    std::fs::write(other_folder.join("notes.md"), "theirs").unwrap();
    assert_eq!(open(&f, &other, &id, None).unwrap_err(), "not_found");
    assert_eq!(list(&f, "user-2", &thread).unwrap_err(), "not_found");
}

#[test]
fn a_file_stays_reachable_after_the_worker_moves_on_but_a_stale_claim_stays_refused() {
    let f = fixture();
    let (thread, item, claim) = declared(&f);
    let id = item["resourceId"].as_str().unwrap().to_string();
    assert_eq!(thread, thread_of(&f));
    f.tree
        .store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE orchestration_workers SET current_generation=current_generation+1 WHERE id=?1",
            [&claim.worker_id],
        )
        .unwrap();
    assert_eq!(
        open(&f, &thread, &id, Some(&claim)).unwrap_err(),
        "not_found"
    );
    let listed = list(&f, "user-1", &thread).unwrap();
    let entry = &listed["resources"][0];
    assert_eq!(entry["resourceId"], id.as_str());
    assert!(
        entry["claim"].is_null(),
        "no worker provenance after the retry"
    );
    assert_eq!(
        open(&f, &thread, &id, None).unwrap()["admission"]["content"],
        "Done"
    );
}

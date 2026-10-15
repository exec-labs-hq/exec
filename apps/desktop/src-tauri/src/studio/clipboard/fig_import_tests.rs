//! Figma import ordering and hostile-reply behavior against the scripted host.
use serde_json::json;

use super::fig_import::import_fig;
use super::tests::{b64, committed, count, deadline, fake_paste, media, prepared, Fake, HASH};

const FIG: &[u8] = b"PK\x03\x04archive";

#[tokio::test]
async fn an_archive_is_read_by_the_host_then_adopted_like_a_paste_and_reports_an_import() {
    let fake = Fake::default();
    fake.reply(Ok(json!({"html":"<!--(figma)-->"})));
    fake.reply(Ok(prepared(json!([{"hash":HASH,"bytes":b64(&[1, 2, 3])}]))));
    fake.installs.lock().unwrap().push_back(Ok(media(HASH)));
    fake.reply(Ok(json!({})));
    fake.reply(Ok(committed()));
    let result = import_fig(&fake, deadline(), FIG.to_vec()).await.unwrap();
    assert_eq!(
        result,
        json!({"kind":"import","hashes":[HASH],"nodeIds":["1:2"]})
    );
    let log = fake.entries();
    let kinds: Vec<String> = log
        .iter()
        .map(|entry| entry.split(' ').take(2).collect::<Vec<_>>().join(" "))
        .collect();
    assert_eq!(
        kinds,
        [
            "check",
            "call import.fig",
            "check",
            "call clipboard.prepare",
            "install 3",
            "call media.register",
            format!("remember {HASH}").as_str(),
            "check",
            "call clipboard.commit",
            "check"
        ]
    );
    assert!(log[1].contains(&b64(FIG)));
    assert!(log[3].contains("<!--(figma)-->"));
    // A person's import keeps no viewport override and no stale state vector.
    assert!(!log[3].contains(r#""at""#) && !log[8].contains("stateVector"));
}

#[tokio::test]
async fn bytes_that_are_not_a_figma_archive_never_reach_the_host() {
    for bytes in [&b""[..], b"\x89PNG\r\n\x1a\n", b"%PDF-1.7"] {
        let fake = Fake::default();
        assert_eq!(
            import_fig(&fake, deadline(), bytes.to_vec())
                .await
                .unwrap_err()
                .code,
            "invalid_arguments"
        );
        assert!(fake.entries().is_empty());
    }
}

#[tokio::test]
async fn a_hostile_host_reply_is_refused_before_any_paste_work() {
    for reply in [
        json!({}),
        json!({"html":""}),
        json!({"html":7}),
        json!({"html":"<b/>","extra":true}),
    ] {
        let fake = fake_paste();
        fake.reply(Ok(reply));
        assert!(import_fig(&fake, deadline(), FIG.to_vec()).await.is_err());
        assert_eq!(count(&fake, "call clipboard.prepare"), 0);
    }
}

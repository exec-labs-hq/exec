//! Paste ordering and hostile-reply behavior against the scripted host and pasteboard.
use serde_json::{json, Value};

use super::tests::{
    b64, committed, count, deadline, fake_paste, history, media, prepared, Fake, HASH,
};
use super::{paste::paste, pasteboard::Snapshot};
use crate::studio::{host::errors, import_job::Point};

#[tokio::test]
async fn paste_with_nothing_usable_reports_none_and_an_image_defers_to_the_import_owner() {
    for (snapshot, kind) in [
        (
            Snapshot {
                html: None,
                image: false,
            },
            "none",
        ),
        (
            Snapshot {
                html: Some("<p>web page</p>".into()),
                image: false,
            },
            "none",
        ),
        (
            Snapshot {
                html: None,
                image: true,
            },
            "image",
        ),
        (
            Snapshot {
                html: Some("<p>web page</p>".into()),
                image: true,
            },
            "image",
        ),
    ] {
        let fake = Fake::default();
        *fake.snapshot.lock().unwrap() = Some(snapshot);
        let value = paste(&fake, deadline(), None, None).await.unwrap();
        assert_eq!(value, json!({"kind":kind}));
        assert_eq!(count(&fake, "call"), 0, "no host work without scene HTML");
    }
}

#[tokio::test]
async fn scene_paste_installs_each_image_then_registers_then_commits_once_in_order() {
    let fake = fake_paste();
    fake.reply(Ok(prepared(json!([{"hash":HASH,"bytes":b64(&[1, 2, 3])}]))));
    fake.installs.lock().unwrap().push_back(Ok(media(HASH)));
    fake.reply(Ok(json!({})));
    fake.reply(Ok(committed()));
    let vector = b64(b"vector");
    let result = paste(
        &fake,
        deadline(),
        Some(vector.clone()),
        Some(Point { x: 5.0, y: 6.0 }),
    )
    .await
    .unwrap();
    assert_eq!(
        result,
        json!({"kind":"scene","nodeIds":["1:2"],"update":b64(b"back"),"history":history()})
    );
    let kinds: Vec<String> = fake
        .entries()
        .iter()
        .map(|entry| entry.split(' ').take(2).collect::<Vec<_>>().join(" "))
        .collect();
    assert_eq!(
        kinds,
        [
            "check",
            "read",
            "call clipboard.prepare",
            "install 3",
            "call media.register",
            format!("remember {HASH}").as_str(),
            "check",
            "call clipboard.commit",
            "check"
        ]
    );
    let log = fake.entries();
    assert!(log[2].contains(r#""at":{"x":5.0,"y":6.0}"#) && log[2].contains("openpencil"));
    assert!(log[7].contains(r#""actor":"person:test""#) && log[7].contains(&vector));
}

#[tokio::test]
async fn an_image_that_fails_installation_or_registration_never_reaches_commit() {
    for failure in ["install", "mismatch", "register", "register_shape"] {
        let fake = fake_paste();
        fake.reply(Ok(prepared(json!([{"hash":HASH,"bytes":b64(&[1, 2, 3])}]))));
        match failure {
            "install" => fake
                .installs
                .lock()
                .unwrap()
                .push_back(Err(errors::invalid())),
            "mismatch" => fake
                .installs
                .lock()
                .unwrap()
                .push_back(Ok(media("fedcba9876543210fedcba9876543210fedcba98"))),
            "register" => {
                fake.installs.lock().unwrap().push_back(Ok(media(HASH)));
                fake.reply(Err(errors::unavailable()));
            }
            _ => {
                fake.installs.lock().unwrap().push_back(Ok(media(HASH)));
                fake.reply(Ok(json!({"unexpected":true})));
            }
        }
        assert!(
            paste(&fake, deadline(), None, None).await.is_err(),
            "{failure}"
        );
        assert_eq!(count(&fake, "call clipboard.commit"), 0, "{failure}");
        assert_eq!(count(&fake, "remember"), 0, "{failure}");
    }
}

#[tokio::test]
async fn hostile_or_oversized_prepare_replies_are_refused_before_any_installation() {
    let image = |hash: &str, bytes: &str| json!({"hash":hash,"bytes":bytes});
    let many: Vec<Value> = (0..65)
        .map(|index| image(&format!("{index:040x}"), &b64(&[1])))
        .collect();
    for reply in [
        json!({"update":b64(b"d"),"nodeIds":["1:2"]}),
        json!({"update":"not base64!","nodeIds":["1:2"],"images":[]}),
        json!({"update":b64(b"d"),"nodeIds":[],"images":[]}),
        json!({"update":b64(b"d"),"nodeIds":["1:2"],"images":[image("BAD", &b64(&[1]))]}),
        json!({"update":b64(b"d"),"nodeIds":["1:2"],"images":[image(HASH, "***")]}),
        json!({"update":b64(b"d"),"nodeIds":["1:2"],"images":[image(HASH, &b64(&[1])), image(HASH, &b64(&[2]))]}),
        json!({"update":b64(b"d"),"nodeIds":["1:2"],"images":many}),
        json!({"update":b64(b"d"),"nodeIds":["1:2"],"images":[],"extra":true}),
    ] {
        let fake = fake_paste();
        fake.reply(Ok(reply));
        assert!(paste(&fake, deadline(), None, None).await.is_err());
        assert_eq!(count(&fake, "install"), 0);
        assert_eq!(count(&fake, "call clipboard.commit"), 0);
    }
}

#[tokio::test]
async fn an_inconsistent_commit_reply_is_never_forwarded() {
    for reply in [
        json!({"nodeIds":["9:9"],"update":b64(b"u"),"history":history()}),
        json!({"nodeIds":["1:2"],"update":b64(b"u")}),
        json!({"nodeIds":["1:2"],"update":b64(b"u"),"history":{"revision":-1}}),
        json!({"nodeIds":["1:2"],"update":b64(b"u"),"history":history(),"actor":"x"}),
    ] {
        let fake = fake_paste();
        fake.reply(Ok(prepared(json!([]))));
        fake.reply(Ok(reply));
        assert!(paste(&fake, deadline(), None, None).await.is_err());
    }
}

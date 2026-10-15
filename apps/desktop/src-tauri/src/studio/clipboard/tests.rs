//! Ordering, validation and deadline behavior against a scripted host and pasteboard.
use std::collections::VecDeque;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use base64::Engine;
use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};

use super::{copy::copy, paste::paste, pasteboard::Snapshot, port::Port};
use crate::studio::{deadline::Deadline, host::errors, manifest};

const PROJECT: &str = "cp_test";
pub(super) const HASH: &str = "0123456789abcdef0123456789abcdef01234567";

#[derive(Default)]
pub(super) struct Fake {
    pub(super) log: Mutex<Vec<String>>,
    pub(super) calls: Mutex<VecDeque<Result<Value, ServiceError>>>,
    pub(super) installs: Mutex<VecDeque<Result<manifest::Media, ServiceError>>>,
    pub(super) snapshot: Mutex<Option<Snapshot>>,
    pub(super) fail_check_after: Option<usize>,
    pub(super) hang_calls: bool,
    pub(super) checks: Mutex<usize>,
}
impl Fake {
    pub(super) fn log(&self, entry: impl Into<String>) {
        self.log.lock().unwrap().push(entry.into());
    }
    pub(super) fn entries(&self) -> Vec<String> {
        self.log.lock().unwrap().clone()
    }
    pub(super) fn reply(&self, value: Result<Value, ServiceError>) {
        self.calls.lock().unwrap().push_back(value);
    }
}
impl Port for Fake {
    fn project_id(&self) -> &str {
        PROJECT
    }
    fn client_id(&self) -> &str {
        "client-a"
    }
    fn actor(&self) -> &str {
        "person:test"
    }
    async fn check(&self) -> Result<(), ServiceError> {
        let mut checks = self.checks.lock().unwrap();
        *checks += 1;
        if self.fail_check_after.is_some_and(|limit| *checks > limit) {
            return Err(errors::unavailable());
        }
        self.log("check");
        Ok(())
    }
    async fn call(&self, op: &str, args: Value) -> Result<Value, ServiceError> {
        self.log(format!("call {op} {args}"));
        if self.hang_calls {
            std::future::pending::<()>().await;
        }
        self.calls
            .lock()
            .unwrap()
            .pop_front()
            .expect("scripted reply")
    }
    async fn install(&self, bytes: Vec<u8>) -> Result<manifest::Media, ServiceError> {
        self.log(format!("install {}", bytes.len()));
        self.installs
            .lock()
            .unwrap()
            .pop_front()
            .expect("scripted install")
    }
    fn remember(&self, media: manifest::Media) -> Result<(), ServiceError> {
        self.log(format!("remember {}", media.hash));
        Ok(())
    }
    async fn read_pasteboard(&self) -> Result<Snapshot, ServiceError> {
        self.log("read");
        self.snapshot
            .lock()
            .unwrap()
            .take()
            .ok_or_else(errors::invalid)
    }
    async fn write_pasteboard(&self, html: String, text: String) -> Result<(), ServiceError> {
        self.log(format!("write {html}|{text}"));
        Ok(())
    }
}

pub(super) fn deadline() -> Deadline {
    Deadline(Instant::now() + Duration::from_secs(5))
}
pub(super) fn b64(bytes: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(bytes)
}
fn ids(list: &[&str]) -> Vec<String> {
    list.iter().map(|id| (*id).to_owned()).collect()
}
pub(super) fn history() -> Value {
    json!({"revision":1,"canUndo":true,"canRedo":false,"undoLabel":"Paste","redoLabel":null})
}
pub(super) fn media(hash: &str) -> manifest::Media {
    manifest::Media {
        hash: hash.into(),
        ext: "png".into(),
        mime: "image/png".into(),
        bytes: 3,
        width: 10,
        height: 10,
        source: "imported".into(),
    }
}
fn scene() -> Snapshot {
    Snapshot {
        html: Some("<!--(openpencil)AAAA(/openpencil)-->".into()),
        image: false,
    }
}
pub(super) fn prepared(images: Value) -> Value {
    json!({"update":b64(b"delta"),"nodeIds":["1:2"],"images":images})
}
pub(super) fn committed() -> Value {
    json!({"nodeIds":["1:2"],"update":b64(b"back"),"history":history()})
}
pub(super) fn fake_paste() -> Fake {
    let fake = Fake::default();
    *fake.snapshot.lock().unwrap() = Some(scene());
    fake
}
pub(super) fn count(fake: &Fake, prefix: &str) -> usize {
    fake.entries()
        .iter()
        .filter(|entry| entry.starts_with(prefix))
        .count()
}

#[tokio::test]
async fn copy_writes_html_and_text_once_after_the_host_and_a_second_authority_check() {
    let fake = Fake::default();
    fake.reply(Ok(json!({"html":"<b>h</b>","plainText":"Card"})));
    copy(&fake, deadline(), &ids(&["1:1", "1:2"]))
        .await
        .unwrap();
    let log = fake.entries();
    assert_eq!(log.len(), 4);
    assert_eq!(log[0], "check");
    assert!(log[1].starts_with(
        r#"call clipboard.copy {"clientId":"client-a","nodeIds":["1:1","1:2"],"projectId":"cp_test"}"#
    ));
    assert_eq!(log[2], "check");
    assert_eq!(log[3], "write <b>h</b>|Card");
}

#[tokio::test]
async fn copy_refuses_invalid_ids_before_any_effect() {
    let many: Vec<String> = (0..1001).map(|index| format!("1:{index}")).collect();
    for list in [vec![], ids(&["1:1", "1:1"]), ids(&[""]), many] {
        let fake = Fake::default();
        assert_eq!(
            copy(&fake, deadline(), &list).await.unwrap_err().code,
            "invalid_arguments"
        );
        assert!(fake.entries().is_empty());
    }
}

#[tokio::test]
async fn copy_that_the_host_refuses_or_misshapes_leaves_the_pasteboard_alone() {
    let oversize = "x".repeat(8 * 1024 * 1024 + 1);
    for reply in [
        Err(errors::too_large()),
        Ok(json!({"html":"<b/>","plainText":"x","extra":1})),
        Ok(json!({"html":5,"plainText":"x"})),
        Ok(json!({"html":"","plainText":"x"})),
        Ok(json!({"html":"<b/>","plainText":oversize})),
    ] {
        let fake = Fake::default();
        fake.reply(reply);
        assert!(copy(&fake, deadline(), &ids(&["1:1"])).await.is_err());
        assert_eq!(count(&fake, "write"), 0);
    }
}

#[tokio::test]
async fn copy_does_not_write_when_authority_is_lost_before_the_effect() {
    let fake = Fake {
        fail_check_after: Some(1),
        ..Fake::default()
    };
    fake.reply(Ok(json!({"html":"<b/>","plainText":"x"})));
    assert_eq!(
        copy(&fake, deadline(), &ids(&["1:1"]))
            .await
            .unwrap_err()
            .code,
        "unavailable"
    );
    assert_eq!(count(&fake, "write"), 0);
}

#[tokio::test]
async fn a_silent_host_ends_copy_and_paste_within_the_deadline_without_an_effect() {
    let short = || Deadline(Instant::now() + Duration::from_millis(300));
    let fake = Fake {
        hang_calls: true,
        ..Fake::default()
    };
    let started = Instant::now();
    assert_eq!(
        copy(&fake, short(), &ids(&["1:1"])).await.unwrap_err().code,
        "timeout"
    );
    assert!(started.elapsed() < Duration::from_secs(3));
    assert_eq!(count(&fake, "write"), 0);
    let fake = Fake {
        hang_calls: true,
        ..Fake::default()
    };
    *fake.snapshot.lock().unwrap() = Some(scene());
    let started = Instant::now();
    assert_eq!(
        paste(&fake, short(), None, None).await.unwrap_err().code,
        "timeout"
    );
    assert!(started.elapsed() < Duration::from_secs(3));
    assert_eq!(count(&fake, "call clipboard.commit"), 0);
}

#[test]
fn only_recognized_scene_payloads_take_the_scene_path() {
    use super::pasteboard::is_scene;
    assert!(is_scene("<meta><span data-metadata=\"<!--(figmeta)AA(/figmeta)-->\"></span><span data-buffer=\"<!--(figma)AA(/figma)-->\">"));
    assert!(is_scene("<!--(openpencil)AA(/openpencil)-->"));
    assert!(!is_scene("<!--(figma)AA(/figma)-->"));
    assert!(!is_scene("<script>alert(1)</script>"));
}

#[test]
fn a_settled_clipboard_operation_leaves_the_registry_immediately() {
    use crate::studio::file_operations::{Kind, Registry};
    let directory = std::env::temp_dir();
    let project = crate::studio::test_project::project(directory, 1);
    let registry = Registry::new(std::sync::Arc::new(|_, _| {}));
    let operation = registry
        .start(
            PROJECT.into(),
            Some("client-a".into()),
            &project.grant,
            Kind::Clipboard,
            false,
        )
        .unwrap();
    operation.finish(Ok(json!({})));
    registry.discard(&operation.token);
    assert!(registry
        .get(&operation.token, project.grant.local_epoch)
        .is_err());
    // Busy repeated Copy never fills the table.
    for _ in 0..200 {
        let operation = registry
            .start(
                PROJECT.into(),
                Some("client-a".into()),
                &project.grant,
                Kind::Clipboard,
                false,
            )
            .unwrap();
        operation.finish(Ok(json!({})));
        registry.discard(&operation.token);
    }
}

#[cfg(target_os = "macos")]
mod mac {
    use objc2_app_kit::NSPasteboard;

    use crate::studio::clipboard::pasteboard::mac::{read_from, write_to};

    #[test]
    fn html_and_plain_text_are_written_together_and_read_back_from_a_private_pasteboard() {
        let board = NSPasteboard::pasteboardWithUniqueName();
        write_to(&board, "<!--(openpencil)AA(/openpencil)-->", "Card").unwrap();
        let snapshot = read_from(&board).unwrap();
        assert_eq!(
            snapshot.html.as_deref(),
            Some("<!--(openpencil)AA(/openpencil)-->")
        );
        assert!(!snapshot.image);
        board.clearContents();
        let empty = read_from(&board).unwrap();
        assert!(empty.html.is_none() && !empty.image);
    }
}

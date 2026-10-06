use super::{parse, queue::Pending};
#[test]
fn warm_and_cold_links_use_one_strict_opaque_id_parser() {
    assert_eq!(
        parse("exec://notification/open?id=notice_12-A"),
        Some("notice_12-A".into())
    );
    assert_eq!(
        parse(&format!("exec://notification/open?id={}", "A".repeat(128))),
        Some("A".repeat(128))
    );
    for text in [
        "exec://notification/open?id=",
        "exec://notification/open?id=a&id=b",
        "exec://notification/open?id=a&loopId=b",
        "exec://notification/open?id=a#",
        "exec://notification/open?id=%61",
        "exec://notification/open?id=a/b",
        "exec://notification/open/?id=a",
        "exec://notification/other?id=a",
        "https://notification/open?id=a",
        "exec://user@notification/open?id=a",
        "exec://notification:80/open?id=a",
        "exec://notification/open?other=a",
        "exec://notification/open?id=é",
        "exec://notification/open?id=a?b",
    ] {
        assert!(parse(text).is_none(), "{text}");
    }
    assert!(parse(&format!("exec://notification/open?id={}", "A".repeat(129))).is_none());
}
#[test]
fn signed_out_or_auth_window_takes_do_not_consume_a_pending_click() {
    let queue = Pending::default();
    assert!(queue.push("opaque-id".into()));
    assert!(queue.take("console", false).is_err());
    assert!(queue.take("auth", true).is_err());
    assert_eq!(
        queue.take("console", true).unwrap(),
        Some("opaque-id".into())
    );
    assert_eq!(queue.take("console", true).unwrap(), None);
}
#[test]
fn pending_activation_is_bounded_latest_and_deduplicated() {
    let queue = Pending::default();
    for index in 0..20 {
        assert!(queue.push(format!("id-{index}")));
    }
    assert!(!queue.push("id-19".into()));
    for index in 12..20 {
        assert_eq!(
            queue.take("console", true).unwrap(),
            Some(format!("id-{index}"))
        );
    }
    assert_eq!(queue.take("console", true).unwrap(), None);
}

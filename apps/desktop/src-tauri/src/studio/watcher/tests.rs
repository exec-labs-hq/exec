use super::*;

#[tokio::test]
async fn transient_authority_refusal_preserves_observed_paths_and_rescan_for_the_next_tick() {
    let expected = BTreeSet::from(["pages/001-page.jsonl".to_owned()]);
    let mut pending = expected.clone();
    let mut rescan = true;
    let refused = authorize_changes(&mut pending, &mut rescan, async {
        Err::<u8, _>(errors::busy())
    })
    .await;
    let preserved = pending == expected && rescan;
    let (current, paths, scan) = authorize_changes(&mut pending, &mut rescan, async { Ok(7) })
        .await
        .unwrap();
    assert_eq!(refused.unwrap_err().code, "busy");
    assert!(
        preserved,
        "a transient authorization error must preserve observed file work"
    );
    assert_eq!(current, 7);
    assert_eq!(paths, expected);
    assert!(scan);
    assert!(pending.is_empty());
    assert!(!rescan);
}

#[tokio::test]
async fn successful_authority_consumes_each_observed_path_once() {
    let expected = BTreeSet::from(["canvas.json".to_owned()]);
    let mut pending = expected.clone();
    let mut rescan = false;
    let (_, paths, scan) = authorize_changes(&mut pending, &mut rescan, async { Ok(()) })
        .await
        .unwrap();
    assert_eq!(paths, expected);
    assert!(!scan);
    let (_, next, next_scan) = authorize_changes(&mut pending, &mut rescan, async { Ok(()) })
        .await
        .unwrap();
    assert!(next.is_empty());
    assert!(!next_scan);
}

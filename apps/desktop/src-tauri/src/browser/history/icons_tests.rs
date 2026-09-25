use super::*;
use crate::browser::profile::store::BrowserStore;

fn store_with_history(urls: &[&str]) -> BrowserStore {
    let store = BrowserStore::in_memory();
    store
        .with(|c| {
            for url in urls {
                c.execute(
                    "INSERT INTO history (url, title, last_visit_ms) VALUES (?1, '', 1)",
                    params![url],
                )?;
            }
            Ok(())
        })
        .unwrap();
    store
}

#[test]
fn only_public_site_names_are_asked() {
    assert_eq!(clean_host(" GitHub.com ").as_deref(), Some("github.com"));
    assert_eq!(
        clean_host("xn--bcher-kva.de").as_deref(),
        Some("xn--bcher-kva.de")
    );
    for bad in [
        "localhost",
        "127.0.0.1",
        "127.0.0.1:47821",
        "[::1]",
        "printer.local",
        "a.com/evil",
        "a.com:8080",
        "a..com",
        "-a.com",
        "a.com.",
        "",
    ] {
        assert_eq!(clean_host(bad), None, "{bad}");
    }
}

#[test]
fn icons_are_kept_for_visited_sites_only_and_asked_again_when_stale() {
    let store = store_with_history(&["https://a.com/page", "http://b.com/", "https://c.com/"]);
    let now = 100 * DAY_MS;
    let fetched = vec![
        (
            "a.com".to_owned(),
            Fetched::Icon("data:image/png;base64,AA==".to_owned()),
        ),
        ("b.com".to_owned(), Fetched::Missing),
        ("c.com".to_owned(), Fetched::Unknown),
    ];
    store.with(|c| remember(c, &fetched, now)).unwrap();
    let hosts: Vec<String> = ["a.com", "b.com", "c.com", "never.com", "a.co"]
        .map(str::to_owned)
        .to_vec();

    let (icons, stale) = store.with(|c| cached(c, &hosts, now + DAY_MS)).unwrap();

    assert_eq!(
        icons.get("a.com").map(String::as_str),
        Some("data:image/png;base64,AA==")
    );
    assert_eq!(icons.len(), 1);
    assert_eq!(
        stale,
        ["c.com"],
        "no answer is asked again; unvisited sites never"
    );

    let (icons, stale) = store
        .with(|c| cached(c, &hosts, now + KEEP_ICON_MS + 1))
        .unwrap();
    assert!(icons.is_empty());
    assert_eq!(stale, ["a.com", "b.com", "c.com"]);
}

#[test]
fn clearing_and_expiry_drop_icons() {
    let store = store_with_history(&["https://a.com/"]);
    let icon = |host: &str| {
        (
            host.to_owned(),
            Fetched::Icon("data:image/png;base64,AA==".to_owned()),
        )
    };
    store.with(|c| remember(c, &[icon("a.com")], 1)).unwrap();
    store
        .with(|c| remember(c, &[icon("b.com")], KEEP_ICON_MS + 10))
        .unwrap();
    let count = |store: &BrowserStore| -> i64 {
        store
            .with(|c| c.query_row("SELECT COUNT(*) FROM site_icons", [], |row| row.get(0)))
            .unwrap()
    };

    store.with(|c| expire(c, KEEP_ICON_MS + 10)).unwrap();
    assert_eq!(count(&store), 1);
    store.with(|c| clear(c)).unwrap();
    assert_eq!(count(&store), 0);
}

#[test]
fn only_real_images_become_icons() {
    let png = [0x89, b'P', b'N', b'G', 0x0D, 0x0A];
    assert!(image_data_url(&png)
        .unwrap()
        .starts_with("data:image/png;base64,"));
    assert!(image_data_url(&[0, 0, 1, 0, 1])
        .unwrap()
        .starts_with("data:image/x-icon;"));
    assert_eq!(image_data_url(b"<!doctype html><title>404</title>"), None);
    assert_eq!(image_data_url(b"<svg onload=alert(1)>"), None);
    assert_eq!(image_data_url(&[]), None);
}

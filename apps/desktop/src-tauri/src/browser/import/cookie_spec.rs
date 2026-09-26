//! One Chrome cookie, described exactly as the built-in browser must store it.
//!
//! The import used to hand cookies to WebKit through a generic cookie type that
//! drops the domain's leading dot and every attribute but `Secure`. Losing the
//! dot turns ".google.com" into a host-only cookie for "google.com", which is
//! never sent to www.google.com, accounts.google.com, or www.youtube.com, so
//! the person stayed signed out. Losing the expiry made every copy a session
//! cookie, gone at the next launch. Losing `HttpOnly` exposed sign-in tokens
//! to page scripts. This module keeps all of them, and is pure so each rule is
//! unit-tested.
//!
//! Google's cookies are never copied. Google binds a sign-in to the browser
//! that made it, so a copy is Chrome's own session used from a second
//! browser: Google rejects it once Chrome renews its key, and may sign Chrome
//! out as well. The person signs in to Google in Exec instead, which makes a
//! session of its own. YouTube is copied: it accepts the copy and renews its
//! own cookies.

use super::chrome::RawCookie;

/// Seconds between 1601-01-01 (Chrome's epoch) and 1970-01-01 (Unix).
const CHROME_TO_UNIX_SECONDS: i64 = 11_644_473_600;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SameSite {
    /// Chrome's "unspecified" and "none": no restriction attribute.
    Unrestricted,
    Lax,
    Strict,
}

#[derive(Debug, Clone, PartialEq)]
pub struct CookieSpec {
    /// Kept exactly: a leading dot means the whole domain, none means one host.
    pub domain: String,
    pub name: String,
    pub value: String,
    pub path: String,
    pub secure: bool,
    pub http_only: bool,
    pub same_site: SameSite,
    /// Unix seconds; `None` is a session cookie, as it was in Chrome.
    pub expires_unix: Option<f64>,
}

/// Describe one decrypted Chrome cookie, or `None` when it must not be copied:
/// Google's, already expired, partitioned to one top-level site (it would leak
/// across sites if stored unpartitioned), or missing a name or domain.
pub fn from_chrome(row: &RawCookie, value: String, now_unix: f64) -> Option<CookieSpec> {
    let host = row.host.trim();
    if host.is_empty()
        || host == "."
        || row.name.is_empty()
        || row.partitioned
        || is_google_host(host)
    {
        return None;
    }
    let expires_unix = if row.has_expires && row.expires_utc > 0 {
        let unix = (row.expires_utc / 1_000_000 - CHROME_TO_UNIX_SECONDS) as f64;
        if unix <= now_unix {
            return None;
        }
        Some(unix)
    } else {
        None
    };
    Some(CookieSpec {
        domain: host.to_owned(),
        name: row.name.clone(),
        value,
        path: if row.path.is_empty() {
            "/".to_owned()
        } else {
            row.path.clone()
        },
        secure: row.secure,
        http_only: row.http_only,
        same_site: match row.same_site {
            1 => SameSite::Lax,
            2 => SameSite::Strict,
            _ => SameSite::Unrestricted,
        },
        expires_unix,
    })
}

/// Whether cookie domain `host` (leading dot or not) is a Google site, one
/// Chrome keeps its Google sign-in on: `google.` followed by a country or
/// generic ending, such as google.com, google.co.in, or google.com.au.
fn is_google_host(host: &str) -> bool {
    let host = host.trim_start_matches('.').to_ascii_lowercase();
    let labels: Vec<&str> = host.split('.').collect();
    match labels.iter().position(|label| *label == "google") {
        Some(at) => is_site_ending(&labels[at + 1..]),
        None => false,
    }
}

/// A country or generic ending of a domain: "com", "co.in", "com.au".
fn is_site_ending(labels: &[&str]) -> bool {
    (1..=2).contains(&labels.len())
        && labels.iter().all(|label| {
            (2..=3).contains(&label.len()) && label.bytes().all(|b| b.is_ascii_alphabetic())
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: f64 = 1_788_220_800.0; // 2026-09-01 UTC

    fn row(host: &str) -> RawCookie {
        RawCookie {
            host: host.to_owned(),
            name: "SID".to_owned(),
            encrypted_value: Vec::new(),
            path: "/".to_owned(),
            secure: true,
            http_only: true,
            same_site: -1,
            // 2027-10-11 in Chrome's microseconds-since-1601.
            expires_utc: 13_467_722_432_000_000,
            has_expires: true,
            partitioned: false,
        }
    }

    #[test]
    fn keeps_the_leading_dot_of_a_domain_cookie() {
        let spec = from_chrome(&row(".example.com"), "v".into(), NOW).unwrap();
        assert_eq!(spec.domain, ".example.com");
        let spec = from_chrome(&row("github.com"), "v".into(), NOW).unwrap();
        assert_eq!(spec.domain, "github.com");
    }

    #[test]
    fn keeps_expiry_http_only_and_same_site() {
        let spec = from_chrome(&row(".example.com"), "v".into(), NOW).unwrap();
        assert_eq!(spec.expires_unix, Some(1_823_248_832.0)); // 2027-10-11 10:00:32 UTC
        assert!(spec.secure && spec.http_only);
        assert_eq!(spec.same_site, SameSite::Unrestricted);

        let mut lax = row(".example.com");
        lax.same_site = 1;
        assert_eq!(
            from_chrome(&lax, "v".into(), NOW).unwrap().same_site,
            SameSite::Lax
        );
        lax.same_site = 2;
        assert_eq!(
            from_chrome(&lax, "v".into(), NOW).unwrap().same_site,
            SameSite::Strict
        );
    }

    #[test]
    fn session_cookies_stay_session_cookies() {
        let mut session = row(".example.com");
        session.has_expires = false;
        session.expires_utc = 0;
        assert_eq!(
            from_chrome(&session, "v".into(), NOW).unwrap().expires_unix,
            None
        );
    }

    #[test]
    fn skips_expired_partitioned_and_nameless_cookies() {
        let mut expired = row(".example.com");
        expired.expires_utc = 13_000_000_000_000_000; // 2012
        assert!(from_chrome(&expired, "v".into(), NOW).is_none());

        let mut partitioned = row(".example.com");
        partitioned.partitioned = true;
        assert!(from_chrome(&partitioned, "v".into(), NOW).is_none());

        let mut nameless = row(".example.com");
        nameless.name.clear();
        assert!(from_chrome(&nameless, "v".into(), NOW).is_none());
        assert!(from_chrome(&row("."), "v".into(), NOW).is_none());
    }

    #[test]
    fn never_copies_a_google_cookie() {
        for host in [
            ".google.com",
            "google.com",
            "accounts.google.com",
            ".mail.google.com",
            ".google.co.in",
            "accounts.google.co.in",
            ".google.com.au",
            ".GOOGLE.COM",
        ] {
            assert!(
                from_chrome(&row(host), "v".into(), NOW).is_none(),
                "{host} is Google's"
            );
        }
    }

    #[test]
    fn copies_youtube_and_sites_that_only_look_like_google() {
        for host in [
            ".youtube.com",
            "www.youtube.com",
            ".googleapis.com",
            ".googleusercontent.com",
            "notgoogle.com",
            ".google.example.com",
            "github.com",
        ] {
            assert!(
                from_chrome(&row(host), "v".into(), NOW).is_some(),
                "{host} is not Google's"
            );
        }
    }
}

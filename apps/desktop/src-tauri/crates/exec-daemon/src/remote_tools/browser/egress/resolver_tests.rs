//! Resolver-injected admission: DNS failure, empty answers, and any private answer are refused.

use std::io;
use std::net::IpAddr;

use super::validate_browser_url_with;

fn answering(ips: &[&str]) -> impl Fn(&str, u16) -> io::Result<Vec<IpAddr>> {
    let ips: Vec<IpAddr> = ips.iter().map(|ip| ip.parse().unwrap()).collect();
    move |_, _| Ok(ips.clone())
}

fn check(ips: &[&str], ports: &[u16]) -> Result<(), String> {
    validate_browser_url_with("http://app.example.test:5173/", ports, &answering(ips)).map(|_| ())
}

#[test]
fn dns_failure_and_empty_answers_fail_closed() {
    let failing = |_: &str, _: u16| -> io::Result<Vec<IpAddr>> {
        Err(io::Error::new(io::ErrorKind::NotFound, "no such host"))
    };
    let err = validate_browser_url_with("http://app.example.test/", &[], &failing).unwrap_err();
    assert!(err.contains("could not be resolved"));
    assert!(check(&[], &[]).is_err());
}

#[test]
fn any_private_or_internal_answer_refuses_the_whole_name() {
    assert!(check(&["93.184.216.34"], &[]).is_ok());
    for answer in [
        ["93.184.216.34", "10.0.0.7"],
        ["192.168.1.9", "93.184.216.34"],
        ["100.64.3.1", "93.184.216.34"],
        ["198.18.0.9", "93.184.216.34"],
        ["93.184.216.34", "fc00::7"],
        ["93.184.216.34", "::ffff:10.0.0.1"],
        ["93.184.216.34", "169.254.169.254"],
    ] {
        assert!(check(&answer, &[]).is_err(), "must refuse {answer:?}");
    }
}

#[test]
fn resolved_loopback_needs_an_admitted_port() {
    assert!(check(&["127.0.0.1"], &[]).is_err());
    assert!(check(&["127.0.0.1"], &[5173]).is_ok());
    assert!(check(&["::1"], &[5173]).is_ok());
    assert!(check(&["127.0.0.1"], &[3000]).is_err());
}

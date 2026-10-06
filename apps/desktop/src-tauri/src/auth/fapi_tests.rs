use super::fapi::*;
use super::AuthService;

const DEV_PUBLISHABLE_KEY: &str = concat!(
    "pk_",
    "test_",
    "cHJvdWQtcmF5LTYwLmNsZXJrLmFjY291bnRzLmRldiQ="
);
const LIVE_PUBLISHABLE_KEY: &str = concat!("pk_", "live_", "Y2xlcmsuZXhlYy5jb20k");

#[test]
fn clerk_fapi_host_is_derived_exactly_from_development_and_live_keys() {
    let development = AuthService::new();
    assert!(is_clerk_frontend_api_url(
        &development,
        &reqwest::Url::parse("https://proud-ray-60.clerk.accounts.dev/v1/client").unwrap(),
        DEV_PUBLISHABLE_KEY,
    ));
    let production = AuthService::new();
    assert!(is_clerk_frontend_api_url(
        &production,
        &reqwest::Url::parse("https://clerk.exec.com/v1/client?rotating_token_nonce=redacted")
            .unwrap(),
        LIVE_PUBLISHABLE_KEY,
    ));
}

#[test]
fn clerk_fapi_host_rejects_unrelated_insecure_and_key_mismatched_urls() {
    let service = AuthService::new();
    assert!(!is_clerk_frontend_api_url(
        &service,
        &reqwest::Url::parse("https://attacker.example/v1/client").unwrap(),
        LIVE_PUBLISHABLE_KEY,
    ));
    assert!(!is_clerk_frontend_api_url(
        &service,
        &reqwest::Url::parse("http://clerk.exec.com/v1/client").unwrap(),
        LIVE_PUBLISHABLE_KEY,
    ));

    let bound = AuthService::new();
    assert!(is_clerk_frontend_api_url(
        &bound,
        &reqwest::Url::parse("https://clerk.exec.com/v1/client").unwrap(),
        LIVE_PUBLISHABLE_KEY,
    ));
    assert!(!is_clerk_frontend_api_url(
        &bound,
        &reqwest::Url::parse("https://proud-ray-60.clerk.accounts.dev/v1/client").unwrap(),
        DEV_PUBLISHABLE_KEY,
    ));
}

#[test]
fn clerk_fapi_response_body_is_bounded() {
    let mut body = Vec::new();
    append_fapi_response_chunk(&mut body, &[0; 8]).expect("small chunk");
    let oversized = vec![0; CLERK_FAPI_RESPONSE_MAX_BYTES];
    assert!(append_fapi_response_chunk(&mut body, &oversized).is_err());
    assert_eq!(body.len(), 8, "rejected chunks must not be appended");
}

#[test]
fn clerk_fapi_request_body_and_headers_are_bounded() {
    let request = |headers, body| ClerkFapiRequest {
        auth_epoch: 1,
        logout: false,
        method: "POST".into(),
        url: "https://clerk.exec.com/v1/client".into(),
        publishable_key: LIVE_PUBLISHABLE_KEY.into(),
        headers,
        body,
    };

    validate_clerk_fapi_request_size(&request(
        vec![("authorization".into(), "Bearer redacted".into())],
        Some("x".repeat(CLERK_FAPI_REQUEST_MAX_BYTES)),
    ))
    .expect("boundary-sized request");

    let oversized_body = request(
        Vec::new(),
        Some("x".repeat(CLERK_FAPI_REQUEST_MAX_BYTES + 1)),
    );
    assert_eq!(
        validate_clerk_fapi_request_size(&oversized_body)
            .expect_err("oversized body")
            .code,
        "clerk_fapi_request_too_large"
    );

    let too_many_headers = request(
        (0..=CLERK_FAPI_MAX_HEADERS)
            .map(|index| (format!("x-test-{index}"), "value".into()))
            .collect(),
        None,
    );
    assert_eq!(
        validate_clerk_fapi_request_size(&too_many_headers)
            .expect_err("too many headers")
            .code,
        "clerk_fapi_headers_too_large"
    );

    let oversized_headers = request(
        vec![("x-test".into(), "x".repeat(CLERK_FAPI_MAX_HEADER_BYTES))],
        None,
    );
    assert_eq!(
        validate_clerk_fapi_request_size(&oversized_headers)
            .expect_err("oversized headers")
            .code,
        "clerk_fapi_headers_too_large"
    );
}

#[test]
fn clerk_fapi_client_is_process_shared() {
    let first = clerk_fapi_client().expect("client");
    let second = clerk_fapi_client().expect("client");
    assert!(std::ptr::eq(first, second));
}

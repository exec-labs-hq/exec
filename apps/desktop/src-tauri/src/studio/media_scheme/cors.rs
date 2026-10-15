//! CORS for the Console page reading media ranges (contracts 8.6.2).

use tauri::http::{header, HeaderValue, Response, StatusCode};

/// Answers the preflight of a ranged `GET`. It reads no media and needs no reference or account.
pub(super) fn preflight() -> Response<Vec<u8>> {
    let mut response = with_cors(Response::new(Vec::new()));
    *response.status_mut() = StatusCode::NO_CONTENT;
    let headers = response.headers_mut();
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_METHODS,
        HeaderValue::from_static("GET, OPTIONS"),
    );
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_HEADERS,
        HeaderValue::from_static("Range"),
    );
    headers.insert(
        header::ACCESS_CONTROL_MAX_AGE,
        HeaderValue::from_static("600"),
    );
    response
}

/// Lets the Console page read the response and the range headers it asked for.
pub(super) fn with_cors(mut response: Response<Vec<u8>>) -> Response<Vec<u8>> {
    let headers = response.headers_mut();
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_ORIGIN,
        HeaderValue::from_static("*"),
    );
    headers.insert(
        header::ACCESS_CONTROL_EXPOSE_HEADERS,
        HeaderValue::from_static("Content-Range, Content-Length, Accept-Ranges"),
    );
    response
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_preflight_allows_a_get_with_a_range_header_and_reads_nothing() {
        let response = preflight();
        assert_eq!(response.status(), StatusCode::NO_CONTENT);
        let headers = response.headers();
        assert_eq!(headers[header::ACCESS_CONTROL_ALLOW_ORIGIN], "*");
        assert_eq!(
            headers[header::ACCESS_CONTROL_ALLOW_METHODS],
            "GET, OPTIONS"
        );
        assert_eq!(headers[header::ACCESS_CONTROL_ALLOW_HEADERS], "Range");
        assert_eq!(headers[header::ACCESS_CONTROL_MAX_AGE], "600");
        assert!(response.body().is_empty());
    }

    #[test]
    fn every_response_lets_the_page_read_the_range_it_asked_for() {
        for code in [
            StatusCode::PARTIAL_CONTENT,
            StatusCode::OK,
            StatusCode::FORBIDDEN,
        ] {
            let mut plain = Response::new(vec![1, 2, 3]);
            *plain.status_mut() = code;
            let response = with_cors(plain);
            assert_eq!(response.status(), code, "the status must not change");
            assert_eq!(response.body(), &vec![1, 2, 3], "the body must not change");
            let headers = response.headers();
            assert_eq!(headers[header::ACCESS_CONTROL_ALLOW_ORIGIN], "*");
            assert_eq!(
                headers[header::ACCESS_CONTROL_EXPOSE_HEADERS],
                "Content-Range, Content-Length, Accept-Ranges"
            );
        }
    }
}

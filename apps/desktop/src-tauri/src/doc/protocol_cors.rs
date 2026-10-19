//! Cross-origin ranged reads from the first-party Console page.
use tauri::http::{header, HeaderValue, Method, Request, Response, StatusCode};

const CONSOLE_ORIGINS: &[&str] = &[
    "tauri://localhost",
    "http://tauri.localhost",
    "https://tauri.localhost",
    "http://localhost:5173",
    "http://127.0.0.1:5174",
];

pub(super) fn handle(
    request: &Request<Vec<u8>>,
    read: impl FnOnce() -> Response<Vec<u8>>,
) -> Response<Vec<u8>> {
    let origin = request.headers().get(header::ORIGIN);
    if origin.is_some_and(|value| {
        !value
            .to_str()
            .is_ok_and(|value| CONSOLE_ORIGINS.contains(&value))
    }) {
        return super::refuse(StatusCode::FORBIDDEN);
    }
    let mut response = match *request.method() {
        Method::OPTIONS => {
            let mut response = super::refuse(StatusCode::NO_CONTENT);
            let headers = response.headers_mut();
            headers.insert(
                header::ACCESS_CONTROL_ALLOW_METHODS,
                HeaderValue::from_static("GET, OPTIONS"),
            );
            headers.insert(
                header::ACCESS_CONTROL_ALLOW_HEADERS,
                HeaderValue::from_static("Range"),
            );
            response
        }
        Method::GET => read(),
        _ => super::refuse(StatusCode::METHOD_NOT_ALLOWED),
    };
    if let Some(origin) = origin {
        let headers = response.headers_mut();
        headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin.clone());
        headers.insert(header::VARY, HeaderValue::from_static("Origin"));
        headers.insert(
            header::ACCESS_CONTROL_EXPOSE_HEADERS,
            HeaderValue::from_static("Content-Range, Content-Length, Accept-Ranges"),
        );
    }
    response
}

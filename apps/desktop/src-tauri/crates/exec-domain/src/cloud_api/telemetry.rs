//! Trace propagation and one log line per cloud request.
//!
//! Every outgoing call carries a W3C `traceparent`, so the API's own logs and
//! this process's logs share one `trace_id` for the same request. Only the
//! method, path, status, timing, and ids are logged - never a body, query, or
//! credential.

use std::time::Instant;

use reqwest::header::HeaderMap;
use reqwest::{Method, StatusCode};

const TARGET: &str = "cloud-api";

pub(super) struct CallTrace {
    trace_id: String,
    span_id: String,
    started: Instant,
}

impl CallTrace {
    pub(super) fn start() -> Self {
        Self {
            trace_id: uuid::Uuid::new_v4().simple().to_string(),
            span_id: uuid::Uuid::new_v4().simple().to_string()[..16].to_owned(),
            started: Instant::now(),
        }
    }

    /// Value for the `traceparent` request header (sampled flag set).
    pub(super) fn traceparent(&self) -> String {
        format!("00-{}-{}-01", self.trace_id, self.span_id)
    }

    /// Successful responses are debug so routine traffic stays quiet; any
    /// non-success status is a warning an operator should see.
    pub(super) fn responded(
        &self,
        method: &Method,
        segments: &[&str],
        status: StatusCode,
        headers: &HeaderMap,
    ) {
        let api_request_id = headers
            .get("x-request-id")
            .and_then(|value| value.to_str().ok());
        let path = segments.join("/");
        let duration_ms = self.started.elapsed().as_millis() as u64;
        if status.is_success() {
            tracing::debug!(target: TARGET, %method, path, status = status.as_u16(), duration_ms, api_request_id, trace_id = %self.trace_id, "cloud request completed");
        } else {
            tracing::warn!(target: TARGET, %method, path, status = status.as_u16(), duration_ms, api_request_id, trace_id = %self.trace_id, "cloud request failed");
        }
    }

    /// The request never produced a response. Only the failure class is logged,
    /// because a transport error's text can embed the URL.
    pub(super) fn unreachable(&self, method: &Method, segments: &[&str], error: &reqwest::Error) {
        tracing::warn!(
            target: TARGET,
            %method,
            path = segments.join("/"),
            duration_ms = self.started.elapsed().as_millis() as u64,
            timeout = error.is_timeout(),
            connect = error.is_connect(),
            trace_id = %self.trace_id,
            "cloud request got no response"
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn traceparent_is_valid_w3c_and_unique_per_call() {
        let first = CallTrace::start().traceparent();
        let parts: Vec<&str> = first.split('-').collect();
        assert_eq!(parts.len(), 4);
        assert_eq!(
            (parts[0], parts[1].len(), parts[2].len(), parts[3]),
            ("00", 32, 16, "01")
        );
        assert!(parts[1..3]
            .iter()
            .all(|part| part.chars().all(|c| c.is_ascii_hexdigit())));
        assert_ne!(first, CallTrace::start().traceparent());
    }
}

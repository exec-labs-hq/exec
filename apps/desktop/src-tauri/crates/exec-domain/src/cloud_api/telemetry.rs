//! Trace propagation, one log line per cloud request, and its request metrics.
//!
//! Every outgoing call carries a W3C `traceparent`, so the API's own logs and
//! this process's logs share one `trace_id` for the same request. Only the
//! method, path, status, timing, and ids are logged - never a body, query, or
//! credential. Metrics carry only the outcome class and the round-trip time.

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
        if !is_metrics_upload(segments) {
            self.record(outcome(status));
        }
        if status.is_success() {
            tracing::debug!(target: TARGET, %method, path, status = status.as_u16(), duration_ms, api_request_id, trace_id = %self.trace_id, "cloud request completed");
        } else {
            tracing::warn!(target: TARGET, %method, path, status = status.as_u16(), duration_ms, api_request_id, trace_id = %self.trace_id, "cloud request failed");
        }
    }

    /// The request never produced a response. Only the failure class is logged,
    /// because a transport error's text can embed the URL.
    pub(super) fn unreachable(&self, method: &Method, segments: &[&str], error: &reqwest::Error) {
        if !is_metrics_upload(segments) {
            self.record("unreachable");
        }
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

impl CallTrace {
    fn record(&self, outcome: &str) {
        let labels = [("outcome", outcome)];
        exec_runtime_metrics::inc(exec_runtime_metrics::APP_CLOUD_REQUESTS_TOTAL, &labels);
        exec_runtime_metrics::observe(
            exec_runtime_metrics::APP_CLOUD_REQUEST_DURATION_SECONDS,
            self.started.elapsed().as_secs_f64(),
            &labels,
        );
    }
}

fn is_metrics_upload(segments: &[&str]) -> bool {
    segments == ["v1", "telemetry", "metrics"]
}

/// The catalog's outcome label for a response.
fn outcome(status: StatusCode) -> &'static str {
    if status.is_success() {
        "ok"
    } else if status.is_client_error() {
        "client_error"
    } else {
        "server_error"
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Mutex, MutexGuard};

    use super::*;
    use crate::cloud_api::{send_authorized, CloudApiClient, Request};

    static METRICS_TEST_LOCK: Mutex<()> = Mutex::new(());

    struct MetricsGuard(#[allow(dead_code)] MutexGuard<'static, ()>);

    impl MetricsGuard {
        fn enable() -> Self {
            let guard = METRICS_TEST_LOCK
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            exec_runtime_metrics::set_enabled(true);
            let _ = exec_runtime_metrics::drain();
            Self(guard)
        }
    }

    impl Drop for MetricsGuard {
        fn drop(&mut self) {
            exec_runtime_metrics::set_enabled(false);
        }
    }

    #[test]
    fn outcomes_are_the_catalogs_closed_set() {
        assert_eq!(outcome(StatusCode::OK), "ok");
        assert_eq!(outcome(StatusCode::NO_CONTENT), "ok");
        assert_eq!(outcome(StatusCode::TOO_MANY_REQUESTS), "client_error");
        assert_eq!(outcome(StatusCode::BAD_GATEWAY), "server_error");
        assert_eq!(outcome(StatusCode::FOUND), "server_error");
    }

    #[test]
    fn a_response_records_one_request_and_one_duration_under_its_outcome() {
        let _metrics = MetricsGuard::enable();
        let refused_before = exec_runtime_metrics::refused_count();
        CallTrace::start().responded(
            &Method::GET,
            &["v1", "usage"],
            StatusCode::SERVICE_UNAVAILABLE,
            &HeaderMap::new(),
        );
        let batch = exec_runtime_metrics::drain().expect("the request was recorded");
        let count_sample = batch
            .samples
            .iter()
            .find(|s| {
                s.name == exec_runtime_metrics::APP_CLOUD_REQUESTS_TOTAL
                    && s.labels.get("outcome").map(String::as_str) == Some("server_error")
            })
            .expect("request counter sample present");
        assert_eq!(count_sample.value, 1.0);
        let duration_sample = batch
            .samples
            .iter()
            .find(|s| {
                s.name == exec_runtime_metrics::APP_CLOUD_REQUEST_DURATION_SECONDS
                    && s.labels.get("outcome").map(String::as_str) == Some("server_error")
            })
            .expect("request duration sample present");
        assert_eq!(duration_sample.buckets.iter().sum::<u64>(), 1);
        assert_eq!(
            exec_runtime_metrics::refused_count(),
            refused_before,
            "the catalog refused our own record"
        );
    }

    #[tokio::test]
    async fn metrics_uploads_never_dirty_the_registry_on_success_failure_or_unreachable() {
        let _metrics = MetricsGuard::enable();
        CallTrace::start().responded(
            &Method::POST,
            &["v1", "telemetry", "metrics"],
            StatusCode::NO_CONTENT,
            &HeaderMap::new(),
        );
        CallTrace::start().responded(
            &Method::POST,
            &["v1", "telemetry", "metrics"],
            StatusCode::BAD_GATEWAY,
            &HeaderMap::new(),
        );
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        drop(listener);
        let client = CloudApiClient::new(&format!("http://{addr}")).unwrap();
        let req =
            Request::post(&["v1", "telemetry", "metrics"], serde_json::json!({"v": 1})).unwrap();
        let _ = send_authorized(&client, "token", req).await;
        assert!(
            exec_runtime_metrics::drain().is_none(),
            "a metrics upload must never dirty the registry it just drained"
        );
    }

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

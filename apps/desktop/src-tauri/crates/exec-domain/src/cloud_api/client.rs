use std::time::Duration;

use crate::reliability::ServiceError;

pub(crate) const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
pub(crate) const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);

/// The managed cloud connection. Construction validates configuration once at
/// startup so no request path has to re-parse or re-trust an environment value.
#[derive(Debug)]
pub struct CloudApiClient {
    pub(super) base_url: reqwest::Url,
    pub(super) http: reqwest::Client,
    /// Image POSTs only: same connect limit, no redirects (a redirect could
    /// resend a purchase) and no client-wide timeout. Each request carries its
    /// own remaining deadline from its `ImageProfile`.
    pub(super) image_http: reqwest::Client,
}

impl CloudApiClient {
    /// Build the client from `EXEC_API_BASE_URL`.
    ///
    /// A non-loopback base URL must use HTTPS. Bearer tokens must never be sent
    /// over plaintext to a remote host, and this is the one place that can
    /// enforce it for every caller.
    pub fn from_environment() -> Result<Self, String> {
        let raw = std::env::var("EXEC_API_BASE_URL")
            .unwrap_or_else(|_| "http://127.0.0.1:8080".to_string());
        Self::new(raw.trim())
    }

    pub fn new(raw_base_url: &str) -> Result<Self, String> {
        let base_url = reqwest::Url::parse(raw_base_url.trim_end_matches('/'))
            .map_err(|_| "cloud_api_base_url_invalid".to_string())?;
        if !base_url.username().is_empty() || base_url.password().is_some() {
            return Err("cloud_api_base_url_invalid".to_string());
        }
        let loopback = matches!(base_url.host_str(), Some("localhost" | "127.0.0.1" | "::1"));
        match base_url.scheme() {
            "https" => {}
            "http" if loopback => {}
            _ => return Err("cloud_api_base_url_insecure".to_string()),
        }
        let http = reqwest::Client::builder()
            .connect_timeout(CONNECT_TIMEOUT)
            .timeout(REQUEST_TIMEOUT)
            .pool_idle_timeout(Duration::from_secs(90))
            .pool_max_idle_per_host(4)
            .build()
            .map_err(|_| "cloud_api_unavailable".to_string())?;
        let image_http = reqwest::Client::builder()
            .connect_timeout(CONNECT_TIMEOUT)
            .redirect(reqwest::redirect::Policy::none())
            .pool_idle_timeout(Duration::from_secs(90))
            .pool_max_idle_per_host(4)
            .build()
            .map_err(|_| "cloud_api_unavailable".to_string())?;
        Ok(Self {
            base_url,
            http,
            image_http,
        })
    }

    /// Resolve a path against the validated base URL.
    ///
    /// Path segments are appended, never interpolated into a parsed string, so
    /// a caller-supplied identifier cannot escape into another host or path.
    pub(crate) fn url(
        &self,
        segments: &[&str],
        query: &[(&str, String)],
    ) -> Result<reqwest::Url, ServiceError> {
        let mut url = self.base_url.clone();
        {
            let mut path = url
                .path_segments_mut()
                .map_err(|_| ServiceError::internal())?;
            for segment in segments {
                path.push(segment);
            }
        }
        if !query.is_empty() {
            let mut pairs = url.query_pairs_mut();
            for (name, value) in query {
                if !value.is_empty() {
                    pairs.append_pair(name, value);
                }
            }
        }
        Ok(url)
    }
}

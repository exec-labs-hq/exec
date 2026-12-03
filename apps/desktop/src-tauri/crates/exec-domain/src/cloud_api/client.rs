use std::path::{Path, PathBuf};
use std::time::Duration;

use super::{errors::cloud_unavailable, oss_endpoint};
use crate::reliability::ServiceError;

pub(crate) const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
pub(crate) const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Debug)]
enum BaseUrlSource {
    Pinned(reqwest::Url),
    DynamicEndpoint {
        data_root: Option<PathBuf>,
        fallback: reqwest::Url,
    },
}

/// The managed cloud connection. Construction validates explicit configuration
/// once at startup, or resolves the validated local OSS endpoint dynamically per
/// request while reusing one HTTP connection pool.
#[derive(Debug)]
pub struct CloudApiClient {
    base_source: BaseUrlSource,
    pub(super) http: reqwest::Client,
    /// Image POSTs only: same connect limit, no redirects (a redirect could
    /// resend a purchase) and no client-wide timeout. Each request carries its
    /// own remaining deadline from its `ImageProfile`.
    pub(super) image_http: reqwest::Client,
}

impl CloudApiClient {
    /// Build the client from `EXEC_API_BASE_URL` or dynamic OSS endpoint discovery.
    pub fn from_environment() -> Result<Self, String> {
        Self::from_environment_with_data_root(None)
    }

    /// Build the client from `EXEC_API_BASE_URL` when non-empty, otherwise resolve
    /// `EXEC_OSS_API_ENDPOINT_FILE` / `<data_root>/oss-api.endpoint.json` dynamically.
    pub fn from_environment_with_data_root(data_root: Option<&Path>) -> Result<Self, String> {
        if let Ok(raw) = std::env::var(oss_endpoint::ENV_API_BASE_URL) {
            let trimmed = raw.trim();
            if !trimmed.is_empty() {
                return Self::new(trimmed);
            }
        }
        let fallback = reqwest::Url::parse(oss_endpoint::DEFAULT_LOOPBACK_API_URL)
            .map_err(|_| "cloud_api_base_url_invalid".to_string())?;
        Self::with_source(BaseUrlSource::DynamicEndpoint {
            data_root: data_root.map(Path::to_path_buf),
            fallback,
        })
    }

    pub fn new(raw_base_url: &str) -> Result<Self, String> {
        let base_url = validate_base_url(raw_base_url)?;
        Self::with_source(BaseUrlSource::Pinned(base_url))
    }

    fn with_source(base_source: BaseUrlSource) -> Result<Self, String> {
        let is_dynamic_oss = matches!(&base_source, BaseUrlSource::DynamicEndpoint { .. });
        let loopback_only = is_dynamic_oss
            || matches!(
                &base_source,
                BaseUrlSource::Pinned(url) if is_loopback_host(url.host_str())
            );
        let mut http_builder = reqwest::Client::builder()
            .connect_timeout(CONNECT_TIMEOUT)
            .timeout(REQUEST_TIMEOUT)
            .pool_idle_timeout(Duration::from_secs(90))
            .pool_max_idle_per_host(4);
        let mut image_builder = reqwest::Client::builder()
            .connect_timeout(CONNECT_TIMEOUT)
            .redirect(reqwest::redirect::Policy::none())
            .pool_idle_timeout(Duration::from_secs(90))
            .pool_max_idle_per_host(4);
        if loopback_only {
            http_builder = http_builder.no_proxy();
            image_builder = image_builder.no_proxy();
        }
        if is_dynamic_oss {
            http_builder = http_builder.redirect(reqwest::redirect::Policy::none());
        }
        let http = http_builder
            .build()
            .map_err(|_| "cloud_api_unavailable".to_string())?;
        let image_http = image_builder
            .build()
            .map_err(|_| "cloud_api_unavailable".to_string())?;
        Ok(Self {
            base_source,
            http,
            image_http,
        })
    }

    fn current_base_url(&self) -> Result<reqwest::Url, ServiceError> {
        match &self.base_source {
            BaseUrlSource::Pinned(url) => Ok(url.clone()),
            BaseUrlSource::DynamicEndpoint {
                data_root,
                fallback,
            } => {
                let endpoint = oss_endpoint::resolve_endpoint_file_path(data_root.as_deref());
                if let Some(url) = endpoint
                    .as_deref()
                    .and_then(oss_endpoint::read_validated_endpoint_url)
                {
                    return Ok(url);
                }
                if oss_endpoint::managed_endpoint_required(endpoint.as_deref()) {
                    return Err(cloud_unavailable());
                }
                Ok(fallback.clone())
            }
        }
    }

    /// Resolve a path against the validated base URL.
    pub(crate) fn url(
        &self,
        segments: &[&str],
        query: &[(&str, String)],
    ) -> Result<reqwest::Url, ServiceError> {
        let mut url = self.current_base_url()?;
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

fn is_loopback_host(host: Option<&str>) -> bool {
    matches!(host, Some("localhost" | "127.0.0.1" | "::1" | "[::1]"))
}

fn validate_base_url(raw_base_url: &str) -> Result<reqwest::Url, String> {
    let base_url = reqwest::Url::parse(raw_base_url.trim_end_matches('/'))
        .map_err(|_| "cloud_api_base_url_invalid".to_string())?;
    if !base_url.username().is_empty() || base_url.password().is_some() {
        return Err("cloud_api_base_url_invalid".to_string());
    }
    let loopback = is_loopback_host(base_url.host_str());
    match base_url.scheme() {
        "https" => Ok(base_url),
        "http" if loopback => Ok(base_url),
        _ => Err("cloud_api_base_url_insecure".to_string()),
    }
}

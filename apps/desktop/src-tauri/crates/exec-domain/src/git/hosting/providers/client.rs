use super::{
    super::process::{invalid, Budget},
    identity::ProviderRepository,
};
use crate::reliability::ServiceError;
use reqwest::{header::HeaderMap, redirect::Policy, Method, Url};
use serde_json::Value;
use std::path::Path;

pub(in crate::git::hosting) struct Client {
    base: Url,
    http: reqwest::Client,
    headers: HeaderMap,
    budget: Budget,
    #[cfg(test)]
    fixture: Option<std::sync::Mutex<Fixture>>,
}
#[cfg(test)]
#[derive(Clone, Debug, PartialEq)]
pub(in crate::git::hosting) struct RecordedRequest {
    pub method: String,
    pub endpoint: String,
    pub body: Option<Value>,
}
#[cfg(test)]
struct Fixture {
    responses: std::collections::VecDeque<Result<Value, ServiceError>>,
    requests: Vec<RecordedRequest>,
}

impl Client {
    pub async fn for_repository(
        root: &Path,
        repo: &ProviderRepository,
        budget: Budget,
    ) -> Result<Self, ServiceError> {
        let headers = super::auth::headers(root, repo, &budget).await?;
        Self::build(&repo.api_base, headers, budget)
    }
    fn build(base: &str, headers: HeaderMap, budget: Budget) -> Result<Self, ServiceError> {
        let http = reqwest::Client::builder()
            .redirect(Policy::none())
            .user_agent("Exec source control")
            .build()
            .map_err(|_| unavailable())?;
        Ok(Self {
            base: Url::parse(base).map_err(|_| invalid())?,
            http,
            headers,
            budget,
            #[cfg(test)]
            fixture: None,
        })
    }
    pub async fn request(
        &self,
        method: &str,
        endpoint: &str,
        body: Option<Value>,
    ) -> Result<Value, ServiceError> {
        #[cfg(test)]
        if let Some(fixture) = &self.fixture {
            let mut fixture = fixture.lock().unwrap();
            fixture.requests.push(RecordedRequest {
                method: method.into(),
                endpoint: endpoint.into(),
                body,
            });
            return fixture
                .responses
                .pop_front()
                .expect("a response fixture for every provider request");
        }
        let (text, _) = self.send(method, endpoint, body, false).await?;
        if text.is_empty() {
            return Ok(serde_json::json!({}));
        }
        serde_json::from_str(&text).map_err(|_| {
            if method == "GET" {
                unavailable()
            } else {
                unknown_outcome()
            }
        })
    }
    pub async fn request_text_excerpt(
        &self,
        method: &str,
        endpoint: &str,
    ) -> Result<(String, bool), ServiceError> {
        #[cfg(test)]
        const LIMIT: usize = 8 * 1024 * 1024;
        if method != "GET" {
            return Err(invalid());
        }
        #[cfg(test)]
        if self.fixture.is_some() {
            let value = self.request(method, endpoint, None).await?;
            return value
                .as_str()
                .map(|text| clip_text(text.to_owned(), LIMIT))
                .ok_or_else(unavailable);
        }
        self.send(method, endpoint, None, true).await
    }
    fn endpoint(&self, endpoint: &str) -> Result<Url, ServiceError> {
        if endpoint.starts_with('/') || Url::parse(endpoint).is_ok() {
            return Err(invalid());
        }
        let metadata = endpoint.is_empty() || endpoint.starts_with('?');
        let url = if metadata {
            let mut base = self.base.clone();
            base.set_path(self.base.path().trim_end_matches('/'));
            base.join(endpoint).map_err(|_| invalid())?
        } else {
            self.base.join(endpoint).map_err(|_| invalid())?
        };
        if url.origin() != self.base.origin()
            || !(url.path().starts_with(self.base.path())
                || (metadata && url.path() == self.base.path().trim_end_matches('/')))
        {
            return Err(invalid());
        }
        Ok(url)
    }
    async fn send(
        &self,
        method: &str,
        endpoint: &str,
        body: Option<Value>,
        allow_excerpt: bool,
    ) -> Result<(String, bool), ServiceError> {
        const LIMIT: usize = 8 * 1024 * 1024;
        if !matches!(method, "GET" | "POST" | "PUT" | "PATCH" | "DELETE") {
            return Err(invalid());
        }
        let url = self.endpoint(endpoint)?;
        let mutating = method != "GET";
        if mutating && self.headers.is_empty() {
            return Err(super::auth::auth_required());
        }
        let mut request = self
            .http
            .request(
                Method::from_bytes(method.as_bytes()).map_err(|_| invalid())?,
                url,
            )
            .headers(self.headers.clone())
            .timeout(self.budget.policy()?.hard_timeout);
        if let Some(body) = body {
            let bytes = serde_json::to_vec(&body).map_err(|_| invalid())?;
            if bytes.len() > 2 * 1024 * 1024 {
                return Err(invalid());
            }
            request = request
                .header("content-type", "application/json")
                .body(bytes);
        }
        let failure = || {
            if mutating {
                unknown_outcome()
            } else {
                unavailable()
            }
        };
        let mut response = request.send().await.map_err(|_| failure())?;
        if !response.status().is_success() {
            let status = response.status().as_u16();
            return Err(
                if mutating && (status == 408 || status >= 500 || (300..400).contains(&status)) {
                    unknown_outcome()
                } else {
                    status_error(status)
                },
            );
        }
        let declared_large = response
            .content_length()
            .is_some_and(|length| length > LIMIT as u64);
        if declared_large && !allow_excerpt {
            return Err(if mutating {
                unknown_outcome()
            } else {
                too_large()
            });
        }
        let mut bytes = std::collections::VecDeque::new();
        let mut truncated = declared_large;
        let mut received = 0usize;
        loop {
            let chunk = match response.chunk().await {
                Ok(Some(chunk)) => chunk,
                Ok(None) => break,
                Err(_) if allow_excerpt && !bytes.is_empty() => {
                    truncated = true;
                    break;
                }
                Err(_) => return Err(failure()),
            };
            if !allow_excerpt && bytes.len().saturating_add(chunk.len()) > LIMIT {
                return Err(if mutating {
                    unknown_outcome()
                } else {
                    too_large()
                });
            }
            let accepted = if allow_excerpt {
                (64 * 1024 * 1024usize)
                    .saturating_sub(received)
                    .min(chunk.len())
            } else {
                chunk.len()
            };
            received = received.saturating_add(accepted);
            bytes.extend(chunk[..accepted].iter().copied());
            if bytes.len() > LIMIT {
                let excess = bytes.len() - LIMIT;
                bytes.drain(..excess);
                truncated = true;
            }
            if accepted < chunk.len() || (allow_excerpt && received >= 64 * 1024 * 1024) {
                truncated = true;
                break;
            }
        }
        let bytes = bytes.into_iter().collect::<Vec<_>>();
        if allow_excerpt {
            let (text, clipped) = clip_text(String::from_utf8_lossy(&bytes).into_owned(), LIMIT);
            Ok((text, truncated || clipped))
        } else {
            String::from_utf8(bytes)
                .map(|text| (text, false))
                .map_err(|_| failure())
        }
    }
    #[cfg(test)]
    pub fn fixture(responses: Vec<Value>) -> Self {
        Self::fixture_results(responses.into_iter().map(Ok).collect())
    }
    #[cfg(test)]
    pub fn fixture_results(responses: Vec<Result<Value, ServiceError>>) -> Self {
        let mut client = Self::build(
            "https://fixture.invalid/api/repository/",
            HeaderMap::new(),
            Budget::new(),
        )
        .unwrap();
        client.fixture = Some(std::sync::Mutex::new(Fixture {
            responses: responses.into(),
            requests: vec![],
        }));
        client
    }
    #[cfg(test)]
    pub fn requests(&self) -> Vec<RecordedRequest> {
        self.fixture
            .as_ref()
            .unwrap()
            .lock()
            .unwrap()
            .requests
            .clone()
    }
    #[cfg(test)]
    pub fn for_test_server(base: &str) -> Self {
        let mut headers = HeaderMap::new();
        headers.insert(
            "authorization",
            reqwest::header::HeaderValue::from_static("Bearer fixture-secret"),
        );
        Self::build(base, headers, Budget::new()).unwrap()
    }
}

use super::http_errors::too_large;
pub(in crate::git::hosting) use super::http_errors::{status_error, unavailable, unknown_outcome};

fn clip_text(mut value: String, limit: usize) -> (String, bool) {
    if value.len() <= limit {
        return (value, false);
    }
    let mut start = value.len() - limit;
    while !value.is_char_boundary(start) {
        start += 1;
    }
    value.drain(..start);
    (value, true)
}

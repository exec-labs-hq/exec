use serde::Serialize;

use crate::reliability::ServiceError;

/// One outgoing cloud request.
pub struct Request<'a> {
    pub method: reqwest::Method,
    pub segments: &'a [&'a str],
    pub query: &'a [(&'a str, String)],
    pub headers: &'a [(&'a str, String)],
    pub body: Option<serde_json::Value>,
}

impl<'a> Request<'a> {
    pub fn get(segments: &'a [&'a str]) -> Self {
        Self {
            method: reqwest::Method::GET,
            segments,
            query: &[],
            headers: &[],
            body: None,
        }
    }

    pub fn with_query(mut self, query: &'a [(&'a str, String)]) -> Self {
        self.query = query;
        self
    }

    /// Attach request headers (e.g. `If-Match` for an optimistic-concurrency
    /// precondition). Values are applied verbatim; callers pass only vetted,
    /// non-secret metadata.
    pub fn with_headers(mut self, headers: &'a [(&'a str, String)]) -> Self {
        self.headers = headers;
        self
    }

    pub fn post(segments: &'a [&'a str], body: impl Serialize) -> Result<Self, ServiceError> {
        Ok(Self {
            method: reqwest::Method::POST,
            segments,
            query: &[],
            headers: &[],
            body: Some(serde_json::to_value(body).map_err(|_| ServiceError::internal())?),
        })
    }

    /// A complete-state write addressed by a client-reserved id.
    ///
    /// Used where the sender is publishing something it already decided, so a
    /// repeat is not a second event. That is what makes a retry after a lost
    /// response safe without an idempotency ledger on either side.
    pub fn put(segments: &'a [&'a str], body: impl Serialize) -> Result<Self, ServiceError> {
        Ok(Self {
            method: reqwest::Method::PUT,
            segments,
            query: &[],
            headers: &[],
            body: Some(serde_json::to_value(body).map_err(|_| ServiceError::internal())?),
        })
    }

    pub fn patch(segments: &'a [&'a str], body: impl Serialize) -> Result<Self, ServiceError> {
        Ok(Self {
            method: reqwest::Method::PATCH,
            segments,
            query: &[],
            headers: &[],
            body: Some(serde_json::to_value(body).map_err(|_| ServiceError::internal())?),
        })
    }

    pub fn delete(segments: &'a [&'a str]) -> Self {
        Self {
            method: reqwest::Method::DELETE,
            segments,
            query: &[],
            headers: &[],
            body: None,
        }
    }
}

use serde::Serialize;

use super::{ImageProfile, MediaProfile};
use crate::reliability::ServiceError;

/// One outgoing cloud request.
pub struct Request<'a> {
    pub method: reqwest::Method,
    pub segments: &'a [&'a str],
    pub query: &'a [(&'a str, String)],
    pub headers: &'a [(&'a str, String)],
    pub body: Option<serde_json::Value>,
    /// Private: only `with_image_profile` sets it; every ordinary constructor is None.
    pub(super) profile: Option<ImageProfile>,
    /// Private: only `with_media_profile` sets it (`POST v1/media/audio`).
    pub(super) media_profile: Option<MediaProfile>,
}

impl<'a> Request<'a> {
    pub fn get(segments: &'a [&'a str]) -> Self {
        Self {
            method: reqwest::Method::GET,
            segments,
            query: &[],
            headers: &[],
            body: None,
            profile: None,
            media_profile: None,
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

    /// Apply the trusted image profile. Accepted only for a body-bearing POST to
    /// exactly `v1/media/images`, so it can never widen another call.
    pub fn with_image_profile(mut self, profile: ImageProfile) -> Result<Self, ServiceError> {
        if self.method != reqwest::Method::POST
            || self.body.is_none()
            || self.segments != ["v1", "media", "images"]
        {
            return Err(ServiceError::new(
                "invalid_request",
                "That request cannot use the image profile.",
                false,
            ));
        }
        self.profile = Some(profile);
        Ok(self)
    }

    /// Apply the trusted audio media profile (`POST v1/media/audio` only).
    pub fn with_media_profile(mut self, profile: MediaProfile) -> Result<Self, ServiceError> {
        if self.method != reqwest::Method::POST
            || self.body.is_none()
            || self.segments != ["v1", "media", "audio"]
        {
            return Err(ServiceError::new(
                "invalid_request",
                "That request cannot use the audio profile.",
                false,
            ));
        }
        self.media_profile = Some(profile);
        Ok(self)
    }

    pub fn post(segments: &'a [&'a str], body: impl Serialize) -> Result<Self, ServiceError> {
        Ok(Self {
            method: reqwest::Method::POST,
            segments,
            query: &[],
            headers: &[],
            body: Some(serde_json::to_value(body).map_err(|_| ServiceError::internal())?),
            profile: None,
            media_profile: None,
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
            profile: None,
            media_profile: None,
        })
    }

    pub fn patch(segments: &'a [&'a str], body: impl Serialize) -> Result<Self, ServiceError> {
        Ok(Self {
            method: reqwest::Method::PATCH,
            segments,
            query: &[],
            headers: &[],
            body: Some(serde_json::to_value(body).map_err(|_| ServiceError::internal())?),
            profile: None,
            media_profile: None,
        })
    }

    pub fn delete(segments: &'a [&'a str]) -> Self {
        Self {
            method: reqwest::Method::DELETE,
            segments,
            query: &[],
            headers: &[],
            body: None,
            profile: None,
            media_profile: None,
        }
    }
}

#![allow(clippy::unwrap_used, clippy::expect_used)]
//! The glue fixture: real `drive` effects over a loopback Go API, real media writes and a
//! recording fake Host (see `glue_tests`).
use std::sync::{Arc, Mutex};

use base64::{engine::general_purpose::STANDARD, Engine};
use exec_domain::cloud_api::{send_authorized_checked, ImageProfile, Request};
use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};

use super::effects::Effects;
use super::errors::post_failure;
use super::fences::BoxFuture;
use super::outputs::{self, Output, Response};
use super::test_server::Server;
use crate::studio::{host::errors, manifest::Media, media_files};

pub(super) struct Glue {
    pub(super) server: Server,
    pub(super) project: Arc<crate::studio::state::Project>,
    host: Mutex<Vec<(String, Value)>>,
    placeholders: Mutex<Vec<String>>,
}
impl Glue {
    pub(super) fn new(script: Vec<(u16, Vec<u8>)>) -> Self {
        let dir = std::env::temp_dir().join(format!("studio-glue-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        Self {
            server: Server::scripted(script),
            project: crate::studio::test_project::project(dir.canonicalize().unwrap(), 1),
            host: Mutex::default(),
            placeholders: Mutex::default(),
        }
    }
    pub(super) fn ops(&self) -> Vec<String> {
        self.host
            .lock()
            .unwrap()
            .iter()
            .map(|call| call.0.clone())
            .collect()
    }
    pub(super) fn call(&self, op: &str) -> Vec<Value> {
        let host = self.host.lock().unwrap();
        host.iter()
            .filter(|call| call.0 == op)
            .map(|call| call.1.clone())
            .collect()
    }
}
impl Drop for Glue {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.project.directory);
    }
}

impl Effects for Glue {
    fn host(
        &self,
        op: &'static str,
        args: Value,
        _: crate::studio::deadline::Deadline,
    ) -> BoxFuture<'_, Result<Value, ServiceError>> {
        self.host
            .lock()
            .unwrap()
            .push((op.to_owned(), args.clone()));
        let reply = if op == "generation.begin" {
            let mut held = self.placeholders.lock().unwrap();
            if args.get("retryOf").is_none() {
                let count = args["request"]["count"].as_u64().unwrap();
                *held = (0..count).map(|index| format!("node{index}")).collect();
            }
            let refs = args["request"]["refs"].as_array().map_or(0, Vec::len);
            let stored =
                vec![json!({"hash":"0123456789abcdef0123456789abcdef01234567","ext":"png"}); refs];
            json!({"placeholders":*held,"refs":stored})
        } else {
            json!({})
        };
        Box::pin(async move { Ok(reply) })
    }
    fn fail(
        &self,
        args: Value,
        _: crate::studio::deadline::Deadline,
    ) -> BoxFuture<'_, Result<Value, ServiceError>> {
        self.host
            .lock()
            .unwrap()
            .push(("generation.fail".into(), args));
        Box::pin(async { Ok(json!({})) })
    }
    fn read_refs(
        &self,
        refs: Vec<(String, String)>,
    ) -> BoxFuture<'_, Result<Vec<Value>, ServiceError>> {
        let encoded = refs
            .iter()
            .map(|_| json!({"media_type":"image/png","b64":"AA=="}))
            .collect();
        Box::pin(async move { Ok(encoded) })
    }
    fn post(
        &self,
        body: Value,
        key: String,
        profile: ImageProfile,
    ) -> BoxFuture<'_, Result<Response, ServiceError>> {
        Box::pin(async move {
            let headers = [("Idempotency-Key", key)];
            let request = Request::post(&["v1", "media", "images"], &body)?
                .with_headers(&headers)
                .with_image_profile(profile)?;
            let bytes = send_authorized_checked(&self.server.client, "token", request, || Ok(()))
                .await
                .map_err(|error| post_failure(error, true))?;
            serde_json::from_slice(&bytes).map_err(|_| errors::unavailable())
        })
    }
    fn decode(
        &self,
        response: Response,
        count: usize,
    ) -> BoxFuture<'_, Result<Vec<Output>, ServiceError>> {
        Box::pin(async move { outputs::decode_all(response, count) })
    }
    fn install(&self, output: Output) -> BoxFuture<'_, Result<Media, ServiceError>> {
        Box::pin(
            async move { media_files::install_generated(&self.project, &output.bytes, || Ok(())) },
        )
    }
    fn remember(&self, media: Media) -> Result<(), ServiceError> {
        self.project
            .media
            .lock()
            .unwrap()
            .insert(media.hash.clone(), media);
        Ok(())
    }
}

pub(super) fn png_reply(count: usize) -> Vec<u8> {
    let png = include_bytes!(concat!(env!("CARGO_MANIFEST_DIR"), "/icons/icon.png"));
    let image = json!({"media_type":"image/png","b64":STANDARD.encode(png)});
    serde_json::to_vec(&json!({"images":vec![image; count],"cost_usd":"0.04"})).unwrap()
}

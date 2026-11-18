//! `drive` executed over fake `Effects` and fake `Fences` (contracts 13.6): the existing runner
//! moved behind the seam, proven without an AppHandle, a Host or a provider. These are
//! characterization tests of the extracted runner, not RED claims.
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use exec_domain::cloud_api::ImageProfile;
use exec_domain::reliability::ServiceError;
use serde_json::{json, Map, Value};

use super::effects::Effects;
use super::fences::{BoxFuture, Fences};
use super::outputs::{Image, Output, Response};
use super::runner::{drive, Plan};
use crate::studio::{deadline::Deadline, host::errors, manifest::Media};

pub(super) type Log = Arc<Mutex<Vec<String>>>;

pub(super) struct Fake {
    log: Log,
    cost: Option<String>,
    fail_install_at: Option<usize>,
    pub(super) installs: AtomicUsize,
    pub(super) posts: AtomicUsize,
    pub(super) complete: Mutex<Option<Value>>,
    /// Set by `post`: models the starting client closing while the purchase is in flight.
    pub(super) client_closes_on_post: Mutex<Option<Arc<AtomicBool>>>,
}
pub(super) fn fake(log: &Log, cost: Option<&str>, fail_install_at: Option<usize>) -> Fake {
    Fake {
        log: log.clone(),
        cost: cost.map(str::to_owned),
        fail_install_at,
        installs: AtomicUsize::new(0),
        posts: AtomicUsize::new(0),
        complete: Mutex::new(None),
        client_closes_on_post: Mutex::new(None),
    }
}
impl Fake {
    fn note(&self, entry: impl Into<String>) {
        self.log.lock().unwrap().push(entry.into());
    }
}

impl Effects for Fake {
    fn host(
        &self,
        op: &'static str,
        args: Value,
        _deadline: Deadline,
    ) -> BoxFuture<'_, Result<Value, ServiceError>> {
        if op == "generation.progress" {
            self.note(format!("progress:{}", args["done"]));
        } else {
            self.note(format!("host:{op}"));
        }
        if op == "generation.complete" {
            *self.complete.lock().unwrap() = Some(args);
        }
        Box::pin(async { Ok(json!({})) })
    }
    fn fail(&self, _args: Value, _grace: Deadline) -> BoxFuture<'_, Result<Value, ServiceError>> {
        self.note("fail");
        Box::pin(async { Ok(json!({})) })
    }
    fn read_refs(
        &self,
        refs: Vec<(String, String)>,
    ) -> BoxFuture<'_, Result<Vec<Value>, ServiceError>> {
        self.note("read_refs");
        let encoded = refs
            .iter()
            .map(|_| json!({"media_type":"image/png","b64":"AA=="}))
            .collect();
        Box::pin(async move { Ok(encoded) })
    }
    fn post(
        &self,
        _body: Value,
        key: String,
        _profile: ImageProfile,
    ) -> BoxFuture<'_, Result<Response, ServiceError>> {
        self.posts.fetch_add(1, Ordering::AcqRel);
        self.note(format!("post:{key}"));
        if let Some(closed) = self.client_closes_on_post.lock().unwrap().as_ref() {
            closed.store(true, Ordering::Release);
        }
        let cost = self.cost.clone();
        Box::pin(async move {
            Ok(Response {
                images: vec![Image {
                    media_type: "image/png".into(),
                    b64: String::new(),
                    raw: None,
                }],
                cost_usd: cost,
                status: None,
                requested: None,
                failure_code: None,
            })
        })
    }
    fn decode(
        &self,
        _response: Response,
        count: usize,
    ) -> BoxFuture<'_, Result<Vec<Output>, ServiceError>> {
        self.note("decode");
        Box::pin(async move {
            Ok((0..count)
                .map(|index| Output {
                    bytes: vec![index as u8],
                    mime: "image/png",
                })
                .collect())
        })
    }
    fn install(&self, _output: Output) -> BoxFuture<'_, Result<Media, ServiceError>> {
        let index = self.installs.fetch_add(1, Ordering::AcqRel);
        self.note("install");
        let failing = self.fail_install_at == Some(index);
        Box::pin(async move {
            if failing {
                return Err(errors::unavailable());
            }
            Ok(Media {
                hash: format!("{index:040x}"),
                ext: "png".into(),
                mime: "image/png".into(),
                bytes: 1,
                width: 8,
                height: 8,
                source: "generated".into(),
            })
        })
    }
    fn remember(&self, _media: Media) -> Result<(), ServiceError> {
        self.note("remember");
        Ok(())
    }
}

/// Fences that log every full check and refuse from the `refuse_from`-th check onward.
pub(super) fn fences(log: &Log, refuse_from: Option<usize>) -> Fences {
    let calls = Arc::new(AtomicUsize::new(0));
    let sink = log.clone();
    let authorize: Arc<
        dyn Fn(Deadline) -> BoxFuture<'static, Result<(), ServiceError>> + Send + Sync,
    > = Arc::new(
        move |_deadline: Deadline| -> BoxFuture<'static, Result<(), ServiceError>> {
            sink.lock().unwrap().push("fence".into());
            let refuse =
                refuse_from.is_some_and(|limit| calls.fetch_add(1, Ordering::AcqRel) >= limit);
            Box::pin(async move {
                if refuse {
                    Err(errors::unavailable())
                } else {
                    Ok(())
                }
            })
        },
    );
    let local: Arc<dyn Fn(Deadline) -> Result<(), ServiceError> + Send + Sync> =
        Arc::new(|_: Deadline| Ok::<(), ServiceError>(()));
    Fences {
        authorize,
        local,
        recheck: None,
        retained: Default::default(),
    }
}

pub(super) fn plan(count: usize, refs: usize) -> Plan {
    Plan {
        count,
        prompt: "sunrise".into(),
        model: "openrouter:a/b".into(),
        params: Map::new(),
        refs: (0..refs)
            .map(|index| (format!("{index:040x}"), "png".to_owned()))
            .collect(),
    }
}

pub(super) async fn run(
    effects: &Fake,
    fences: &Fences,
    plan: &Plan,
) -> (Result<(), ServiceError>, Option<String>) {
    let deadline = Deadline(Instant::now() + Duration::from_secs(60));
    let mut cost = None;
    let result = drive(fences, effects, "gen_test", deadline, plan, &mut cost).await;
    (result, cost)
}

pub(super) fn without_fences(log: &Log) -> Vec<String> {
    log.lock()
        .unwrap()
        .iter()
        .filter(|entry| *entry != "fence")
        .cloned()
        .collect()
}

/// Fences that model the live Person client lease: once `closed`, a full check refuses.
pub(super) fn lease_fences(log: &Log, closed: &Arc<AtomicBool>) -> Fences {
    let (sink, closed) = (log.clone(), closed.clone());
    let retained: Arc<AtomicBool> = Default::default();
    let seen = retained.clone();
    let authorize: Arc<
        dyn Fn(Deadline) -> BoxFuture<'static, Result<(), ServiceError>> + Send + Sync,
    > = Arc::new(
        move |_: Deadline| -> BoxFuture<'static, Result<(), ServiceError>> {
            sink.lock().unwrap().push("fence".into());
            let refuse = closed.load(Ordering::Acquire) && !seen.load(Ordering::Acquire);
            Box::pin(async move {
                if refuse {
                    Err(errors::unavailable())
                } else {
                    Ok(())
                }
            })
        },
    );
    let local: Arc<dyn Fn(Deadline) -> Result<(), ServiceError> + Send + Sync> =
        Arc::new(|_: Deadline| Ok::<(), ServiceError>(()));
    Fences {
        authorize,
        local,
        recheck: None,
        retained,
    }
}

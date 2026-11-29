//! Run-scoped inference proxy. Only the sandbox's Unix socket can reach it.

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use ring::rand::{SecureRandom, SystemRandom};
use tokio::net::UnixListener;
use tokio::sync::watch;
use tokio::task::JoinHandle;

use super::proxy_http::handle_proxy_conn;
use super::relay_server::serve;
use super::relay_socket::RelaySocket;

const DEFAULT_ANTHROPIC_UPSTREAM: &str = "https://api.anthropic.com";
const DEFAULT_OPENAI_UPSTREAM: &str = "https://api.openai.com";
const CONNECTION_TIMEOUT: Duration = Duration::from_secs(130);
pub(super) const CONTAINER_INFERENCE_PORT: u16 = 17891;

pub trait UpstreamCredentialSource: Send + Sync {
    fn provider_key(&self, harness_id: &str) -> Option<String>;
    fn runner_lease_bearer(&self) -> Option<String>;
}

#[derive(Clone)]
pub struct ProxyConfig {
    pub deadline_at_ms: i64,
    pub pinned_model: Option<String>,
    pub anthropic_upstream: String,
    pub openai_upstream: String,
    pub cloud_api_upstream: Option<String>,
}

impl Default for ProxyConfig {
    fn default() -> Self {
        Self {
            deadline_at_ms: i64::MAX,
            pinned_model: None,
            anthropic_upstream: DEFAULT_ANTHROPIC_UPSTREAM.to_owned(),
            openai_upstream: DEFAULT_OPENAI_UPSTREAM.to_owned(),
            cloud_api_upstream: None,
        }
    }
}

pub struct ScopedSandboxProxy {
    socket: RelaySocket,
    sandbox_token: Arc<str>,
    stop_tx: watch::Sender<bool>,
    worker: Option<JoinHandle<()>>,
}

impl ScopedSandboxProxy {
    pub async fn start(
        requested_socket: &Path,
        config: ProxyConfig,
        creds: Arc<dyn UpstreamCredentialSource>,
    ) -> Result<Self, String> {
        let mut raw = [0u8; 32];
        SystemRandom::new()
            .fill(&mut raw)
            .map_err(|_| "proxy_rng_failed")?;
        let sandbox_token: Arc<str> = format!(
            "sbx_tok_{}",
            raw.iter().map(|b| format!("{b:02x}")).collect::<String>()
        )
        .into();
        let socket = RelaySocket::prepare(requested_socket)?;
        let listener = UnixListener::bind(socket.path()).map_err(|_| "proxy_bind_failed")?;
        socket.set_permissions()?;
        let (stop_tx, stop_rx) = watch::channel(false);
        let expected_token = sandbox_token.clone();
        let config = Arc::new(config);
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(120))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|_| "proxy_http_client_failed")?;

        let worker = tokio::spawn(async move {
            serve(
                stop_rx,
                || listener.accept(),
                |stream| {
                    let (config, token, creds, client) = (
                        config.clone(),
                        expected_token.clone(),
                        creds.clone(),
                        client.clone(),
                    );
                    async move {
                        tokio::time::timeout(
                            CONNECTION_TIMEOUT,
                            handle_proxy_conn(stream, &config, &token, creds.as_ref(), &client),
                        )
                        .await
                        .map_err(|_| std::io::ErrorKind::TimedOut)?
                    }
                },
            )
            .await;
        });
        Ok(Self {
            socket,
            sandbox_token,
            stop_tx,
            worker: Some(worker),
        })
    }

    pub fn socket_path(&self) -> &Path {
        self.socket.path()
    }

    pub fn sandbox_token(&self) -> &str {
        &self.sandbox_token
    }

    pub fn container_base_url(&self, prefix: &str) -> String {
        format!(
            "http://127.0.0.1:{CONTAINER_INFERENCE_PORT}/{}",
            prefix.trim_start_matches('/')
        )
    }

    pub async fn shutdown(&mut self) {
        let _ = self.stop_tx.send(true);
        if let Some(worker) = self.worker.take() {
            if worker.await.is_err() {
                tracing::warn!(target: "sandbox", code = "proxy_worker_shutdown_failed", "Could not join sandbox inference relay");
            }
        }
        self.socket.cleanup();
    }
}

impl Drop for ScopedSandboxProxy {
    fn drop(&mut self) {
        let _ = self.stop_tx.send(true);
        if let Some(worker) = self.worker.take() {
            worker.abort();
        }
    }
}

/// The outcome the renderer needs to open the right background tab.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartedWorker {
    pub worker_id: String,
    pub run_id: String,
    pub thread_id: String,
    /// A managed worker's own chat tab, opened in the background by the renderer.
    /// None for a terminal worker, which is watched in a terminal tab instead.
    pub conversation_id: Option<String>,
    /// A terminal worker's owned PTY, which its tab attaches to. None for a
    /// managed worker.
    pub pty_id: Option<String>,
    pub harness_id: String,
    pub model_id: Option<String>,
    pub model_effort: Option<String>,
    pub title: String,
    pub role_name: String,
}

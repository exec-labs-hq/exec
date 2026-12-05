use super::*;

struct Credentials(&'static str);
impl CredentialStore for Credentials {
    fn read(&self, _: &str) -> Result<String, CredentialFailure> {
        Ok(self.0.to_owned())
    }
}

pub(super) fn external_mode(read_only: bool) -> RelayMode {
    external_mode_with_secret(read_only, "credential")
}

pub(super) fn external_mode_with_secret(read_only: bool, secret: &'static str) -> RelayMode {
    RelayMode::External(ExternalMode::new(
        ExternalArgs {
            connection_id: "editor".to_owned(),
            workspace_path: "/checkout".to_owned(),
            toolsets: vec!["canvas".to_owned(), "memory".to_owned()],
            read_only,
        },
        Arc::new(Credentials(secret)),
    ))
}

struct Authority(Arc<AtomicBool>);
impl CapabilityAuthority for Authority {
    fn verify_external(&self, request: &ExternalRequest, token: &str) -> Option<ExternalScope> {
        if !self.0.load(Ordering::SeqCst) || token != "credential" {
            return None;
        }
        Some(ExternalScope {
            connection_id: request.connection_id.clone(),
            user_id: "user".to_owned(),
            account_epoch: 1,
            grant_revision: 1,
            session_id: "editor-session".to_owned(),
            thread_id: "thread".to_owned(),
            project_id: "project".to_owned(),
            workspace_path: request.workspace_path.clone(),
            run_id: None,
            policy: ExternalPolicy {
                toolsets: request.toolsets.clone(),
                allow_write: !request.read_only,
                allow_external: false,
                personal_memory: false,
            },
            expires_at_ms: i64::MAX,
        })
    }

    fn awaiting_external_native(&self, _: &ExternalRequest, token: &str) -> bool {
        !self.0.load(Ordering::SeqCst) && token == "credential"
    }

    fn still_valid_external(&self, _: &ExternalScope) -> bool {
        self.0.load(Ordering::SeqCst)
    }

    fn verify(&self, _: &str) -> Option<ConversationScope> {
        None
    }

    fn still_valid(&self, _: &ConversationScope) -> bool {
        false
    }

    fn permits_loop_run(&self, _: &ConversationScope) -> bool {
        false
    }
}

pub(super) fn start_external_hub(socket: &std::path::Path, ready: Arc<AtomicBool>) -> FakeExec {
    let hub = Hub::new();
    hub.set_authority(Arc::new(Authority(ready)));
    hub.registry()
        .register(Arc::new(TestTool {
            provider: "memory",
            name: "memory_retrieve",
            effect: Effect::Read,
        }))
        .unwrap();
    FakeExec::start_hub(socket, hub)
}

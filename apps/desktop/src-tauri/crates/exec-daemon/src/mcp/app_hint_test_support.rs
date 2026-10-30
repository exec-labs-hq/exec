use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};

use exec_domain::auth_session::{AccountError, AccountLease, AuthSessionPort};
use exec_mcp_hub::{Hub, Principal, Provider, ToolCall};
use exec_mcp_protocol::tool::{Effect, ToolClass, ToolDescriptor};
use serde_json::json;

use super::{AppChannel, AppTools};
use crate::wire::{ServerTransportFrame, WireToolContext};

type AccountHook = Box<dyn FnOnce() + Send>;
type CallHook = Box<dyn FnOnce(&AppTools, &str) + Send>;
use super::hint_sessions::{Session, Started};

pub(super) struct Accounts {
    pub before_read: Mutex<Option<AccountHook>>,
    pub account: Option<AccountLease>,
}

impl AuthSessionPort for Accounts {
    fn current_account(&self) -> Result<Option<AccountLease>, AccountError> {
        let hook = self.before_read.lock().unwrap().take();
        if let Some(hook) = hook {
            hook();
        }
        Ok(self.account.clone())
    }
}

#[derive(Default)]
pub(super) struct Channel {
    sent: Mutex<Vec<ServerTransportFrame>>,
    tools: Mutex<Weak<AppTools>>,
    pub before_settle: Mutex<Option<CallHook>>,
    connection: Mutex<String>,
}

impl AppChannel for Channel {
    fn send(&self, frame: ServerTransportFrame) -> bool {
        let call_id = match &frame {
            ServerTransportFrame::ToolCall { call_id, .. } => Some(call_id.clone()),
            _ => None,
        };
        self.sent.lock().unwrap().push(frame);
        if let Some(call_id) = call_id {
            let tools = self.tools.lock().unwrap().upgrade().unwrap();
            let hook = self.before_settle.lock().unwrap().take();
            if let Some(hook) = hook {
                hook(&tools, &call_id);
            }
            tools.settle(
                &self.connection.lock().unwrap(),
                &call_id,
                Ok(json!({"ok": true}).into()),
            );
        }
        true
    }

    fn send_session_ended(&self, session: String) -> bool {
        self.sent
            .lock()
            .unwrap()
            .push(ServerTransportFrame::ToolSessionEnded { session });
        true
    }
}

impl Channel {
    pub fn contexts(&self) -> Vec<Option<WireToolContext>> {
        self.sent
            .lock()
            .unwrap()
            .iter()
            .filter_map(|frame| match frame {
                ServerTransportFrame::ToolCall { context, .. } => Some(context.as_deref().cloned()),
                _ => None,
            })
            .collect()
    }
}

pub(super) struct Fixture {
    pub tools: Arc<AppTools>,
    pub provider: Arc<dyn Provider>,
    pub channel: Arc<Channel>,
    pub accounts: Arc<Accounts>,
    pub hub: Arc<Hub>,
    started: Arc<Started>,
}

impl Fixture {
    pub fn new() -> Self {
        Self::with_account(Some(AccountLease {
            user_id: "user-1".into(),
            epoch: 7,
        }))
    }

    pub fn with_account(account: Option<AccountLease>) -> Self {
        let accounts = Arc::new(Accounts {
            before_read: Mutex::new(None),
            account,
        });
        let hub = Hub::new();
        let started = Started::register(&hub);
        let tools = AppTools::new(hub.clone(), accounts.clone());
        let channel = Arc::new(Channel::default());
        *channel.tools.lock().unwrap() = Arc::downgrade(&tools);
        *channel.connection.lock().unwrap() = "conn-1".into();
        let catalog = ["browser_read", "canvas_list"]
            .into_iter()
            .map(|name| ToolDescriptor {
                name: name.into(),
                title: None,
                description: "Read current state.".into(),
                input_schema: json!({"type": "object"}),
                effect: Effect::Read,
                scope: None,
                timeout_ms: None,
                max_in_flight: None,
                class: ToolClass::Call,
            })
            .collect();
        tools.attach("conn-1", channel.clone(), catalog, None);
        let provider = tools
            .current
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .registered
            .clone();
        Self {
            tools,
            provider,
            channel,
            accounts,
            hub,
            started,
        }
    }

    pub fn session(&self, workspace: Option<&str>) -> Arc<Mutex<Session>> {
        Arc::new(Mutex::new(Session::start(
            &self.hub,
            &self.started,
            workspace,
        )))
    }

    pub fn reconnect(&self, connection: &str) -> Arc<dyn Provider> {
        *self.channel.connection.lock().unwrap() = connection.into();
        self.tools.attach(
            connection,
            self.channel.clone(),
            self.provider.catalog(),
            None,
        );
        self.tools
            .current
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .registered
            .clone()
    }
}

pub(super) fn call(id: &str, session: &str, tool: &str) -> ToolCall {
    ToolCall {
        call_id: id.into(),
        session: session.into(),
        tool: tool.into(),
        principal: Principal::LocalUser,
        arguments: json!({}),
        deadline: Instant::now() + Duration::from_secs(5),
    }
}

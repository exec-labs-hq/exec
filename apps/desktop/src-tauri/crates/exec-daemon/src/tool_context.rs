//! Verified agent identity carried only over the authenticated native channel.

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum WireToolPrincipal {
    LocalUser,
    Terminal {
        user_id: String,
        account_epoch: u64,
        thread_id: String,
        terminal_id: String,
        project_id: String,
        workspace_path: String,
        capability_id: String,
    },
    ExternalClient {
        connection_id: String,
        user_id: String,
        account_epoch: u64,
        grant_revision: u64,
        session_id: String,
        thread_id: String,
        project_id: String,
        workspace_path: String,
        run_id: Option<String>,
    },
    Conversation {
        user_id: String,
        thread_id: String,
        conversation_id: String,
        run_id: Option<String>,
        capability_id: String,
    },
    Canvas {
        user_id: String,
        account_epoch: u64,
        thread_id: String,
        project_id: String,
        run_id: String,
        harness_session_id: String,
        capability_id: String,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub struct WireToolAccount {
    pub user_id: String,
    pub epoch: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub struct WireToolContext {
    pub call_id: String,
    pub principal: WireToolPrincipal,
    pub account: WireToolAccount,
    pub workspace_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub external_owner: Option<String>,
}

impl WireToolContext {
    pub(crate) fn valid_for(&self, call_id: &str) -> bool {
        if self.call_id != call_id
            || !identity(&self.call_id)
            || !identity(&self.account.user_id)
            || self
                .external_owner
                .as_ref()
                .is_some_and(|owner| !identity(owner))
            || self
                .workspace_path
                .as_ref()
                .is_some_and(|path| path.trim().is_empty() || path.len() > 4096)
        {
            return false;
        }
        match &self.principal {
            WireToolPrincipal::LocalUser => true,
            WireToolPrincipal::Terminal {
                user_id,
                account_epoch,
                thread_id,
                terminal_id,
                project_id,
                workspace_path,
                capability_id,
            } => {
                user_id == &self.account.user_id
                    && *account_epoch == self.account.epoch
                    && [user_id, thread_id, terminal_id, project_id, capability_id]
                        .into_iter()
                        .all(|value| identity(value))
                    && self.workspace_path.as_deref() == Some(workspace_path.as_str())
            }
            WireToolPrincipal::ExternalClient {
                connection_id,
                user_id,
                account_epoch,
                grant_revision,
                session_id,
                thread_id,
                project_id,
                workspace_path,
                run_id,
            } => {
                user_id == &self.account.user_id
                    && *account_epoch == self.account.epoch
                    && *grant_revision > 0
                    && [connection_id, user_id, session_id, thread_id, project_id]
                        .into_iter()
                        .all(|value| identity(value))
                    && self.workspace_path.as_deref() == Some(workspace_path.as_str())
                    && run_id.as_ref().is_none_or(|value| identity(value))
            }
            WireToolPrincipal::Conversation {
                user_id,
                thread_id,
                conversation_id,
                run_id,
                capability_id,
            } => {
                user_id == &self.account.user_id
                    && [user_id, thread_id, conversation_id, capability_id]
                        .into_iter()
                        .all(|value| identity(value))
                    && run_id.as_ref().is_none_or(|value| identity(value))
            }
            WireToolPrincipal::Canvas {
                user_id,
                account_epoch,
                thread_id,
                project_id,
                run_id,
                harness_session_id,
                capability_id,
            } => {
                user_id == &self.account.user_id
                    && *account_epoch == self.account.epoch
                    && [
                        user_id,
                        thread_id,
                        project_id,
                        run_id,
                        harness_session_id,
                        capability_id,
                    ]
                    .into_iter()
                    .all(|value| identity(value))
            }
        }
    }
}

fn identity(value: &str) -> bool {
    !value.trim().is_empty() && value.len() <= 512
}

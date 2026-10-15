//! Verified agent identity carried only over the authenticated native channel.

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum WireToolPrincipal {
    LocalUser,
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
}

impl WireToolContext {
    pub(crate) fn valid_for(&self, call_id: &str) -> bool {
        if self.call_id != call_id
            || !identity(&self.call_id)
            || !identity(&self.account.user_id)
            || self
                .workspace_path
                .as_ref()
                .is_some_and(|path| path.trim().is_empty() || path.len() > 4096)
        {
            return false;
        }
        match &self.principal {
            WireToolPrincipal::LocalUser => true,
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

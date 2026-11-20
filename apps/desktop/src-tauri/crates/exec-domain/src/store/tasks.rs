mod appearance;
mod destinations;
mod engine;
mod identity;
#[cfg(test)]
mod identity_tests;
mod identity_types;
mod page;
mod personal;
mod personal_scope;
mod profile;
mod runtime;
mod scope;
mod sql;
mod types;

#[cfg(test)]
mod purpose_tests;

pub use appearance::{AppearancePatch, PersonalAppearance};
pub use identity_types::{
    PersonalDestinationPage, PersonalIdentity, PersonalIdentityError, PersonalIdentityPatch,
    PersonalIdentityResult, PersonalNameMatch,
};
pub use personal_scope::{PersonalScope, PersonalScopeAccess};
pub use profile::PersonalBotProfile;
pub use types::{TaskPage, TaskSummary};

#[cfg(test)]
mod tests;

#[cfg(test)]
pub(crate) mod personal_tests;

pub(crate) use sql::VISIBLE_TASK_CONVERSATION_SQL;

#[cfg(test)]
mod bot_profile_tests;
#[cfg(test)]
mod destinations_tests;
#[cfg(test)]
mod identity_fixture;

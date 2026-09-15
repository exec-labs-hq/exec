use super::super::*;

/// The non-secret identity attributes persisted alongside an execution
/// workspace. Authentication providers own verification and token handling.
#[derive(Clone, Debug, serde::Deserialize, Eq, PartialEq, serde::Serialize)]
pub struct PublicUser {
    pub id: String,
    pub email: String,
    pub email_verified: bool,
    pub display_name: String,
    pub given_name: String,
    pub family_name: String,
    pub avatar_url: String,
}

impl Store {
    pub fn upsert_user(&self, user: &PublicUser) -> Result<(), String> {
        let now = chrono::Utc::now().timestamp();
        self.lock_connection()?
            .execute(
                "INSERT INTO users( \
                   id,email,email_verified,display_name,given_name,family_name,avatar_url,updated_at,last_seen_at \
                 ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?8) \
                 ON CONFLICT(id) DO UPDATE SET \
                   email=excluded.email,email_verified=excluded.email_verified, \
                   display_name=excluded.display_name,given_name=excluded.given_name, \
                   family_name=excluded.family_name,avatar_url=excluded.avatar_url, \
                   updated_at=excluded.updated_at,last_seen_at=excluded.last_seen_at",
                params![
                    user.id,
                    user.email,
                    user.email_verified,
                    user.display_name,
                    user.given_name,
                    user.family_name,
                    user.avatar_url,
                    now
                ],
            )
            .map_err(db_error)?;
        Ok(())
    }
}

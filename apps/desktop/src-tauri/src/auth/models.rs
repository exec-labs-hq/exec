use base64::{
    engine::general_purpose::{URL_SAFE, URL_SAFE_NO_PAD},
    Engine as _,
};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NativeSession {
    pub token: String,
    pub expires_at: i64,
    pub generation: u64,
    /// The organization the refreshed Clerk session currently claims.
    ///
    /// Native code uses this only for local routing and for stamping usage
    /// ownership. The Go API remains the cryptographic verifier: nothing here
    /// grants access on its own.
    pub active_organization_id: Option<String>,
    pub active_organization_role: Option<String>,
}

/// Acknowledges only the lifecycle values of one accepted native session commit.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClerkSessionReceipt {
    pub auth_epoch: u64,
    pub became_signed_in: bool,
}

/// The active organization reported by the webview's refreshed Clerk session.
///
/// This is presentation and routing context, not an authorization grant. The
/// Go API independently verifies the signed `org_id` claim on every request.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub struct ActiveOrganization {
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default)]
    pub role: Option<String>,
}

impl ActiveOrganization {
    /// Extract the Workspace context from the exact bearer native will later
    /// send to the API. Keeping a separately supplied organization id created
    /// two competing session truths in the desktop.
    pub(super) fn from_session_token(token: &str) -> Result<Self, String> {
        #[derive(Deserialize)]
        struct ClerkOrgV2 {
            #[serde(default)]
            id: Option<String>,
            #[serde(default)]
            rol: Option<String>,
        }

        #[derive(Deserialize)]
        struct Claims {
            #[serde(default)]
            org_id: Option<String>,
            #[serde(default)]
            org_role: Option<String>,
            #[serde(default)]
            o: Option<ClerkOrgV2>,
        }

        let payload = token
            .split('.')
            .nth(1)
            .filter(|value| !value.is_empty())
            .ok_or_else(|| "invalid_session".to_string())?;
        let decoded = URL_SAFE_NO_PAD
            .decode(payload)
            .or_else(|_| URL_SAFE.decode(payload))
            .map_err(|_| "invalid_session".to_string())?;
        let claims: Claims =
            serde_json::from_slice(&decoded).map_err(|_| "invalid_session".to_string())?;
        let id = claims
            .o
            .as_ref()
            .and_then(|o| o.id.clone())
            .or(claims.org_id);
        let role = claims
            .o
            .as_ref()
            .and_then(|o| o.rol.clone())
            .or(claims.org_role);
        Self { id, role }.normalized()
    }

    /// Reject shapes the rest of the desktop should never observe, so a
    /// malformed value becomes "no organization" rather than a bad identifier
    /// that later reaches a URL or a database row.
    pub(super) fn normalized(self) -> Result<Self, String> {
        let id = match self.id.as_deref().map(str::trim) {
            None | Some("") => None,
            Some(id) => {
                let valid = id.len() <= 64
                    && id.len() > 4
                    && id.starts_with("org_")
                    && id[4..].chars().all(|c| c.is_ascii_alphanumeric());
                if !valid {
                    return Err("invalid_organization".to_string());
                }
                Some(id.to_string())
            }
        };
        let role = match self.role.as_deref().map(str::trim) {
            Some("org:admin") | Some("admin") => Some("org:admin".to_string()),
            Some("org:member") | Some("member") => Some("org:member".to_string()),
            // An unknown provider role is carried as no role, never as admin.
            _ => None,
        };
        // A role without an organization is meaningless context.
        Ok(Self {
            role: id.as_ref().and(role),
            id,
        })
    }
}

pub use exec_domain::store::PublicUser;

#[derive(Clone)]
pub(super) struct ClerkSession {
    pub(super) token: String,
    pub(super) expires_at: i64,
    pub(super) generation: u64,
    pub(super) user: PublicUser,
    pub(super) active_organization_id: Option<String>,
    pub(super) active_organization_role: Option<String>,
}

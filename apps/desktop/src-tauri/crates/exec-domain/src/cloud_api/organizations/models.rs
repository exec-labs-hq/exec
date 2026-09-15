use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OrganizationView {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub slug: String,
    #[serde(default)]
    pub image_url: String,
    pub verification_status: String,
    #[serde(default)]
    pub archived: bool,
    pub current_role: String,
    pub capabilities: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BootstrapView {
    pub state: String,
    #[serde(default)]
    pub active_organization: Option<OrganizationView>,
    #[serde(default)]
    pub memberships: Vec<OrganizationView>,
    #[serde(default)]
    pub pending_invitations: Vec<serde_json::Value>,
    #[serde(default)]
    pub suggested_name: Option<String>,
}

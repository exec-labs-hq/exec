use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct PublicUser {
    pub id: String,
    pub email: String,
    pub email_verified: bool,
    pub display_name: String,
    pub given_name: String,
    pub family_name: String,
    pub avatar_url: String,
    pub locale: String,
}
#[derive(Clone, Deserialize)]
pub struct TokenPair {
    pub access_token: String,
    pub refresh_token: String,
    pub expires_in: i64,
    #[serde(rename = "refresh_expires_at")]
    pub _refresh_expires_at: String,
    pub absolute_session_expires_at: String,
    pub user: PublicUser,
}
#[derive(Deserialize)]
struct ErrorBody {
    error: ErrorDetail,
}
#[derive(Deserialize)]
struct ErrorDetail {
    code: String,
}
#[derive(Clone)]
pub struct ApiClient {
    base: String,
    http: reqwest::Client,
}
impl ApiClient {
    pub fn new(base: String) -> Self {
        Self {
            base: base.trim_end_matches('/').into(),
            http: reqwest::Client::builder()
                .connect_timeout(std::time::Duration::from_secs(5))
                .timeout(std::time::Duration::from_secs(15))
                .pool_idle_timeout(std::time::Duration::from_secs(60))
                .build()
                .expect("valid bounded auth HTTP client configuration"),
        }
    }
    pub fn google_start_url(&self) -> String {
        format!("{}/v1/auth/google/start", self.base)
    }
    pub async fn exchange(
        &self,
        code: &str,
        device_id: &str,
        device_name: &str,
    ) -> Result<TokenPair, String> {
        self.post(
            "/v1/auth/exchange",
            serde_json::json!({"code":code,"device_id":device_id,"device_name":device_name}),
        )
        .await
    }
    pub async fn me(&self, access: &str) -> Result<PublicUser, String> {
        #[derive(Deserialize)]
        struct MeBody {
            user: PublicUser,
        }
        let response = self
            .http
            .get(format!("{}/v1/me", self.base))
            .bearer_auth(access)
            .send()
            .await
            .map_err(|_| "network_unavailable".to_string())?;
        if response.status().is_success() {
            return response
                .json::<MeBody>()
                .await
                .map(|b| b.user)
                .map_err(|_| "invalid_server_response".into());
        }
        let status = response.status();
        let code = response
            .json::<ErrorBody>()
            .await
            .map(|v| v.error.code)
            .unwrap_or_else(|_| format!("http_{}", status.as_u16()));
        Err(code)
    }
    pub async fn refresh(&self, token: &str) -> Result<TokenPair, String> {
        self.post(
            "/v1/auth/refresh",
            serde_json::json!({"refresh_token":token}),
        )
        .await
    }
    async fn post(&self, path: &str, body: serde_json::Value) -> Result<TokenPair, String> {
        let response = self
            .http
            .post(format!("{}{}", self.base, path))
            .json(&body)
            .send()
            .await
            .map_err(|_| "network_unavailable".to_string())?;
        if response.status().is_success() {
            return response
                .json()
                .await
                .map_err(|_| "invalid_server_response".into());
        };
        let status = response.status();
        let code = response
            .json::<ErrorBody>()
            .await
            .map(|v| v.error.code)
            .unwrap_or_else(|_| format!("http_{}", status.as_u16()));
        Err(code)
    }
    pub async fn logout(&self, access: &str) {
        let _ = self
            .http
            .post(format!("{}/v1/auth/logout", self.base))
            .bearer_auth(access)
            .send()
            .await;
    }
}

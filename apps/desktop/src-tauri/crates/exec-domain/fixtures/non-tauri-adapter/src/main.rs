//! Standalone adapter fixture proving exec-domain is usable without Tauri.

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

use exec_domain::{
    AppContext, NullEventSink, PrincipalProvider, SystemClock, VerifiedPrincipal,
};

struct FixturePrincipal;

impl PrincipalProvider for FixturePrincipal {
    fn current_principal(&self) -> Option<VerifiedPrincipal> {
        Some(VerifiedPrincipal {
            user_id: "fixture-user".to_owned(),
            organization_id: Some("fixture-org".to_owned()),
            organization_role: None,
        })
    }
}

struct FixtureBackupActivity;

impl exec_domain::store::backup::BackupActivityProbe for FixtureBackupActivity {
    fn backup_is_safe(&self) -> bool {
        true
    }
}

struct FixtureCloudGateway;

impl exec_domain::cloud_api::CloudGateway for FixtureCloudGateway {
    fn send_bytes<'a>(
        &'a self,
        _request: exec_domain::cloud_api::Request<'a>,
    ) -> Pin<
        Box<
            dyn Future<Output = Result<Vec<u8>, exec_domain::reliability::ServiceError>>
                + Send
                + 'a,
        >,
    > {
        Box::pin(async { Err(exec_domain::reliability::ServiceError::internal()) })
    }
}

fn main() {
    let _ = exec_domain::CRATE_PURPOSE;
    let context = AppContext::new(
        Arc::new(FixturePrincipal),
        Arc::new(NullEventSink),
        Arc::new(SystemClock),
    );
    assert_eq!(context.principal().current_principal().unwrap().user_id, "fixture-user");
    assert!(context.clock().now_millis() > 0);

    let activity: Arc<dyn exec_domain::store::backup::BackupActivityProbe> =
        Arc::new(FixtureBackupActivity);
    assert!(activity.backup_is_safe());

    let _gateway: Arc<dyn exec_domain::cloud_api::CloudGateway> = Arc::new(FixtureCloudGateway);

    let _: fn(&std::path::Path) -> Result<exec_domain::store::Store, String> =
        exec_domain::store::Store::open;
}

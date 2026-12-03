use super::*;

#[test]
fn queue_rejects_overload_and_closed_worker_without_blocking_the_caller() {
    let (queue, mut worker) = mpsc::channel(1);
    assert!(submit(&queue, 17, "list").is_ok());
    assert!(matches!(submit(&queue, 18, "list"), Err(Failure::Busy)));
    assert_eq!(worker.try_recv().unwrap().value, 17);
    drop(worker);
    assert!(matches!(
        submit(&queue, 19, "list"),
        Err(Failure::Unavailable)
    ));
}

#[test]
fn an_in_flight_take_cannot_outlive_its_privacy_or_account_epoch() {
    let auth = crate::auth::AuthService::new();
    let sign_in = |id: &str| {
        auth.synchronize(
            "fixture-token".into(),
            chrono::Utc::now().timestamp() + 600,
            crate::auth::PublicUser {
                id: id.into(),
                email: String::new(),
                email_verified: false,
                display_name: String::new(),
                given_name: String::new(),
                family_name: String::new(),
                avatar_url: String::new(),
            },
        )
        .unwrap();
    };
    sign_in("original");
    let take = CaptureScope {
        owner: Owner {
            auth: auth.clone(),
            epoch: auth.transition_epoch(),
            id: "original".into(),
        },
        revision: 0,
    };
    assert!(take.can_record(0).unwrap());
    assert!(!take.can_record(1).unwrap());
    auth.clear().unwrap();
    sign_in("second");
    assert!(take.can_record(0).is_err());
    auth.clear().unwrap();
    sign_in("original");
    assert!(take.can_record(0).is_err());
}

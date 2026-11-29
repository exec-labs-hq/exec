use super::*;

#[tokio::test]
async fn admitted_local_dev_relay_closes_when_the_grant_is_revoked() {
    let upstream = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
    let port = upstream.local_addr().unwrap().port();
    let scope = CallerScope {
        user_id: "owner".into(),
        project_id: "project".into(),
        thread_id: "thread".into(),
        conversation_id: None,
        run_id: None,
        worktree: Default::default(),
    };
    let grants = Arc::new(PortGrants::default());
    grants.set(&scope, port, true);
    let proxy = BrowserProxy::start(&Handle::current(), grants.clone(), scope.clone()).unwrap();
    assert!(proxy
        .chromium_args()
        .contains(&"--proxy-bypass-list=<-loopback>".to_owned()));
    let mut browser = TcpStream::connect(proxy.address).await.unwrap();
    let mut header = [0u8; 2];

    timeout(Duration::from_secs(5), async {
        browser.write_all(&[5, 1, 0]).await.unwrap();
        browser.read_exact(&mut header).await.unwrap();
        assert_eq!(header, [5, 0]);

        let [high, low] = port.to_be_bytes();
        browser
            .write_all(&[5, 1, 0, 1, 127, 0, 0, 1, high, low])
            .await
            .unwrap();
        let (mut dev_server, _) = upstream.accept().await.unwrap();
        let mut ready = [0u8; 10];
        browser.read_exact(&mut ready).await.unwrap();
        assert_eq!(ready[..2], [5, 0]);

        dev_server.write_all(b"ready").await.unwrap();
        let mut body = [0u8; 5];
        browser.read_exact(&mut body).await.unwrap();
        assert_eq!(&body, b"ready");

        grants.set(&scope, port, false);
        assert_eq!(browser.read(&mut body).await.unwrap(), 0);
        assert!(proxy.used_revoked_port(&|p| grants.allowed(&scope, p)));
    })
    .await
    .expect("granted relay closes promptly on revoke");
}

use super::startup_hooks::{StartupHook, StartupPoint};
use super::*;

pub(super) struct StartupFixture {
    pub(super) host: Arc<HostBridge>,
    pub(super) events: Arc<Mutex<Vec<Value>>>,
    reached: Option<tokio::sync::oneshot::Receiver<()>>,
    release: Option<std::sync::mpsc::Sender<()>>,
    retained: Option<tokio::sync::oneshot::Receiver<Arc<Connection>>>,
    observed: Arc<Mutex<Option<Arc<Connection>>>>,
}

impl StartupFixture {
    pub(super) fn held(at: StartupPoint) -> Self {
        let (sender, reached) = tokio::sync::oneshot::channel();
        let sender = Mutex::new(Some(sender));
        let (release, wait) = std::sync::mpsc::channel();
        let wait = Mutex::new(wait);
        let once = AtomicBool::new(false);
        let (retained_sender, retained) = tokio::sync::oneshot::channel();
        let retained_sender = Mutex::new(Some(retained_sender));
        let observed = Arc::new(Mutex::new(None));
        let capture = observed.clone();
        let hook: StartupHook = Arc::new(move |point, connection| {
            if let Some(connection) = connection {
                *capture.lock().unwrap() = Some(connection.clone());
                if let Some(sender) = retained_sender.lock().unwrap().take() {
                    let _ = sender.send(connection);
                }
            }
            if point == at && !once.swap(true, Ordering::AcqRel) {
                let _ = sender.lock().unwrap().take().unwrap().send(());
                // This is the actual blocking worker, never an OS callback.
                let _ = wait.lock().unwrap().recv_timeout(Duration::from_secs(5));
            }
        });
        let events = Arc::new(Mutex::new(Vec::new()));
        let captured = events.clone();
        let launch = Launch {
            program: super::super::host::paths::resolve().unwrap().program,
            arguments: vec![
                "-e".into(),
                format!(
                    r#"
process.stdout.write(JSON.stringify({{t:'ready',v:1,engine:'{}',pid:process.pid}})+'\n');
let input='';
process.stdin.on('data',chunk=>{{
  input+=chunk;
  let end;
  while((end=input.indexOf('\n'))>=0){{
    const line=input.slice(0,end); input=input.slice(end+1);
    if(JSON.parse(line).t==='shutdown') process.exit(0);
  }}
}});
setInterval(()=>{{}},1000);
"#,
                    "1d15d455f2f5d30f8ede05ed6a041c9502ec3e9c"
                )
                .into(),
            ],
            directory: std::env::temp_dir(),
        };
        let host = HostBridge::new(
            Ok(launch),
            1,
            Arc::new(move |_, event| {
                captured.lock().unwrap().push(event);
            }),
        );
        *host.startup_hook.lock().unwrap() = Some(hook);
        Self {
            host,
            events,
            reached: Some(reached),
            release: Some(release),
            retained: Some(retained),
            observed,
        }
    }

    pub(super) async fn reached(&mut self) {
        tokio::time::timeout(Duration::from_secs(4), self.reached.take().unwrap())
            .await
            .unwrap()
            .unwrap();
    }

    pub(super) async fn retained(&mut self) -> Arc<Connection> {
        tokio::time::timeout(Duration::from_secs(4), self.retained.take().unwrap())
            .await
            .unwrap()
            .unwrap()
    }

    pub(super) fn release(&mut self) {
        if let Some(sender) = self.release.take() {
            let _ = sender.send(());
        }
    }
}

impl Drop for StartupFixture {
    fn drop(&mut self) {
        self.release();
        self.host.fence(2, true);
        if let Some(connection) = self
            .observed
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .as_ref()
        {
            connection.fail(errors::unavailable());
        }
        if let Some(connection) = self.host.capture_current() {
            connection.fail(errors::unavailable());
        }
    }
}

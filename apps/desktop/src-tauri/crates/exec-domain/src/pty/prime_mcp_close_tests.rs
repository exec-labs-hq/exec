use super::*;
use std::{
    fs,
    io::{BufRead, BufReader},
    process::{Command, Stdio},
    time::Duration,
};

#[test]
fn shutdown_acknowledgement_does_not_prove_the_private_daemon_has_exited() {
    let root = tempfile::tempdir_in("/tmp").unwrap();
    let socket = root.path().join("daemon.sock");
    let mut child=Command::new("/usr/bin/python3").args(["-c",r#"
import socket,sys,json
s=socket.socket(socket.AF_UNIX);s.bind(sys.argv[1]);s.listen();print('ready',flush=True)
c,_=s.accept();f=c.makefile('rwb',buffering=0)
f.write((json.dumps({'type':'daemon_hello','protocol':{'name':'prime-agent.daemon','version':7}})+'\n').encode())
r=json.loads(f.readline());f.write((json.dumps({'type':'response','id':r['id'],'command':'shutdown','success':True})+'\n').encode())
sys.stdin.read()
"#]).arg(&socket).stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
    BufReader::new(child.stdout.take().unwrap())
        .read_line(&mut String::new())
        .unwrap();
    let result = shutdown::shutdown_private(&socket, Duration::from_millis(100));
    let _ = finish_fixture(&mut child, Duration::ZERO);
    assert!(
        result.is_err(),
        "an acknowledged shutdown while the daemon stays alive is incomplete"
    );
    assert!(fs::symlink_metadata(socket).is_ok());
}

fn daemon_with_force(root: &std::path::Path, leave_child: bool) -> (std::process::Child, u32) {
    let mut child=Command::new("/usr/bin/python3").args(["-c",r#"
import socket,sys,json,subprocess
worker=subprocess.Popen(['/usr/bin/python3','-c','import time;time.sleep(30)']) if sys.argv[2]=='true' else None
s=socket.socket(socket.AF_UNIX);s.bind(sys.argv[1]);s.listen();print(worker.pid if worker else 0,flush=True)
while True:
 c,_=s.accept();f=c.makefile('rwb',buffering=0)
 f.write((json.dumps({'type':'daemon_hello','protocol':{'name':'prime-agent.daemon','version':7}})+'\n').encode())
 r=json.loads(f.readline());f.write((json.dumps({'type':'response','id':r['id'],'command':'shutdown','success':True})+'\n').encode())
 if r['command'].get('force'):sys.exit(0)
 c.close()
"#]).arg(root.join("daemon.sock")).arg(leave_child.to_string()).stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
    let mut line = String::new();
    BufReader::new(child.stdout.take().unwrap())
        .read_line(&mut line)
        .unwrap();
    (child, line.trim().parse().unwrap())
}

#[test]
fn cleanup_confirms_a_force_shutdown_physical_exit_and_keeps_failed_owner_for_retry() {
    for leave_child in [false, true] {
        let directory = tempfile::tempdir_in("/tmp").unwrap();
        let path = directory.path().to_path_buf();
        let (mut child, worker) = daemon_with_force(&path, leave_child);
        let worker_birth = crate::pty::process_identity::ProcessIdentity::capture(worker);
        let mut owner = PrimeMcp {
            socket: path.join("daemon.sock"),
            directory: Some(directory),
            closing: shutdown::OwnedProcesses::default(),
        };
        let result = shutdown::close_private(
            &owner.socket,
            &mut owner.closing,
            Duration::from_millis(300),
        );
        let natural_exit = finish_fixture(&mut child, Duration::from_millis(500));
        let retained = path.exists();
        let mut retry = Ok(());
        if leave_child {
            // Stop only the deliberately orphaned fixture, even when a regression will fail below.
            if worker_birth.is_some_and(|identity| identity.is_live()) {
                unsafe {
                    libc::kill(worker as i32, libc::SIGKILL);
                }
            }
            let until = std::time::Instant::now() + Duration::from_secs(1);
            while crate::pty::process_identity::ProcessIdentity::capture(worker).is_some()
                && std::time::Instant::now() < until
            {
                std::thread::sleep(Duration::from_millis(10));
            }
            retry = owner.close_confirmed();
        }
        drop(owner);
        assert!(
            natural_exit,
            "shutdown must exit naturally; fixture cleanup must not hide a regression"
        );
        assert_eq!(result.is_ok(), !leave_child);
        assert!(retained, "failed close retains the exact private owner");
        assert!(
            retry.is_ok(),
            "explicit retry uses retained birth identities after socket owner exited"
        );
        assert!(!path.exists());
    }
}

fn finish_fixture(child: &mut std::process::Child, natural_bound: Duration) -> bool {
    let deadline = std::time::Instant::now() + natural_bound;
    loop {
        if matches!(child.try_wait(), Ok(Some(_))) {
            return true;
        }
        if std::time::Instant::now() >= deadline {
            break;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    let _ = child.kill();
    let cleanup = std::time::Instant::now() + Duration::from_secs(1);
    while !matches!(child.try_wait(), Ok(Some(_))) && std::time::Instant::now() < cleanup {
        std::thread::sleep(Duration::from_millis(10));
    }
    false
}

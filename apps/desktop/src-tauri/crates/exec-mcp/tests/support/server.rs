use super::Socket;
use serde_json::Value;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::Shutdown;
use std::os::unix::net::{UnixListener, UnixStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

fn accept(listener: &UnixListener, stop: &AtomicBool) -> Option<UnixStream> {
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        if stop.load(Ordering::Acquire) {
            return None;
        }
        match listener.accept() {
            Ok((stream, _)) => {
                // The shared listener is nonblocking and macOS accepted sockets inherit
                // that flag, which would ignore the read timeout below. Same step as
                // exec-mcp/src/tests.rs FakeExec.
                stream.set_nonblocking(false).unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(3)))
                    .unwrap();
                stream
                    .set_write_timeout(Some(Duration::from_secs(3)))
                    .unwrap();
                return Some(stream);
            }
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                assert!(Instant::now() < deadline, "stub did not connect");
                thread::sleep(Duration::from_millis(5));
            }
            Err(error) => panic!("listener failed: {error}"),
        }
    }
}

pub struct Server {
    thread: Option<JoinHandle<()>>,
    done: Receiver<()>,
    pub frames: Arc<Mutex<Vec<Value>>>,
    stop: Arc<AtomicBool>,
    connection: Arc<Mutex<Option<UnixStream>>>,
}
impl Server {
    pub fn fake(socket: &Socket, welcome: Value) -> Self {
        Self::start(socket, move |mut stream, frames| {
            let mut input = BufReader::new(stream.try_clone().unwrap());
            let mut hello = String::new();
            input.read_line(&mut hello).unwrap();
            frames
                .lock()
                .unwrap()
                .push(serde_json::from_str(&hello).unwrap());
            let mut response = serde_json::to_vec(&welcome).unwrap();
            response.push(b'\n');
            stream.write_all(&response).unwrap();
            loop {
                let mut line = String::new();
                match input.read_line(&mut line) {
                    Ok(0) => break,
                    Ok(_) => frames
                        .lock()
                        .unwrap()
                        .push(serde_json::from_str(&line).unwrap()),
                    Err(error)
                        if matches!(
                            error.kind(),
                            std::io::ErrorKind::ConnectionReset | std::io::ErrorKind::BrokenPipe
                        ) =>
                    {
                        break
                    }
                    Err(error) => panic!("stub left unread bytes: {error}"),
                }
            }
        })
    }

    pub fn hub(socket: &Socket, hub: Arc<exec_mcp_hub::Hub>) -> Self {
        Self::start(socket, move |stream, frames| {
            let capture = Arc::new(Mutex::new(Vec::new()));
            let reader = Tap {
                stream: stream.try_clone().unwrap(),
                bytes: capture.clone(),
            };
            let closer = stream.try_clone().unwrap();
            hub.serve(
                reader,
                stream,
                move || {
                    let _ = closer.shutdown(Shutdown::Both);
                },
                exec_mcp_hub::Principal::LocalUser,
                &|| false,
            )
            .unwrap();
            let bytes = capture.lock().unwrap();
            for line in bytes
                .split(|byte| *byte == b'\n')
                .filter(|line| !line.is_empty())
            {
                frames
                    .lock()
                    .unwrap()
                    .push(serde_json::from_slice(line).unwrap());
            }
        })
    }

    fn start(
        socket: &Socket,
        handler: impl FnOnce(UnixStream, Arc<Mutex<Vec<Value>>>) + Send + 'static,
    ) -> Self {
        let listener = socket.listener.try_clone().unwrap();
        let frames = Arc::new(Mutex::new(Vec::new()));
        let received = frames.clone();
        let (completed, done) = mpsc::sync_channel(1);
        let stop = Arc::new(AtomicBool::new(false));
        let stopping = stop.clone();
        let connection = Arc::new(Mutex::new(None));
        let active = connection.clone();
        let thread = thread::spawn(move || {
            if let Some(stream) = accept(&listener, &stopping) {
                *active.lock().unwrap() = Some(stream.try_clone().unwrap());
                handler(stream, received);
                active.lock().unwrap().take();
            }
            completed.send(()).unwrap();
        });
        Self {
            thread: Some(thread),
            done,
            frames,
            stop,
            connection,
        }
    }

    pub fn finish(mut self) -> Vec<Value> {
        self.done.recv_timeout(Duration::from_secs(5)).unwrap();
        self.thread.take().unwrap().join().unwrap();
        let frames = self.frames.lock().unwrap().clone();
        frames
    }
}

struct Tap {
    stream: UnixStream,
    bytes: Arc<Mutex<Vec<u8>>>,
}
impl Read for Tap {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        let count = self.stream.read(buffer)?;
        self.bytes
            .lock()
            .unwrap()
            .extend_from_slice(&buffer[..count]);
        Ok(count)
    }
}
impl Drop for Server {
    fn drop(&mut self) {
        if let Some(thread) = self.thread.take() {
            self.stop.store(true, Ordering::Release);
            if let Some(stream) = self.connection.lock().unwrap().take() {
                let _ = stream.shutdown(Shutdown::Both);
            }
            match self.done.recv_timeout(Duration::from_secs(5)) {
                Ok(()) | Err(mpsc::RecvTimeoutError::Disconnected) => {
                    let _ = thread.join();
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    // The test failed to respect its owned five-second cleanup deadline.
                    if !thread::panicking() {
                        panic!("mock hub did not stop");
                    }
                }
            }
        }
    }
}

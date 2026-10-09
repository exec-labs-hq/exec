//! A socket fixture proves readiness only for the nonce received by the child.
use exec_daemon::memory::MemorySupervisor;
use exec_memory_protocol::{
    frames::{read_frame, write_frame},
    MemoryOp, MemoryProtocolError, MemoryRequest, MemoryResponse, MemoryResult, ServiceHealth,
};
use exec_memoryd::shutdown::ShutdownSignal;
use std::{fs, time::Duration};
use tokio::net::UnixListener;

pub async fn start(supervisor: &MemorySupervisor, authenticate_child: bool) -> ShutdownSignal {
    let socket = supervisor.manager().query_socket().to_path_buf();
    let owner_file = socket.parent().unwrap().join("child-owner");
    fs::create_dir_all(socket.parent().unwrap()).unwrap();
    let listener = UnixListener::bind(&socket).unwrap();
    let shutdown = ShutdownSignal::new();
    let mut signal = shutdown.clone();
    tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = signal.recv() => break,
                connection = listener.accept() => {
                    let (mut stream, _) = connection.unwrap();
                    let Ok(Ok(bytes)) = tokio::time::timeout(Duration::from_millis(500), read_frame(&mut stream)).await else { continue; };
                    let request: MemoryRequest = serde_json::from_slice(&bytes).unwrap();
                    let result = match request.op {
                        MemoryOp::Health => Ok(MemoryResult::Health(ServiceHealth::Ready)),
                        MemoryOp::OwnedHealth { owner_token } if authenticate_child && fs::read_to_string(&owner_file).ok().as_deref() == Some(&owner_token) => Ok(MemoryResult::Health(ServiceHealth::Ready)),
                        _ => Err(MemoryProtocolError::Unauthorized("Different child owner".into())),
                    };
                    let response = MemoryResponse { request_id: request.request_id, result };
                    let _ = tokio::time::timeout(Duration::from_millis(500), write_frame(&mut stream, &serde_json::to_vec(&response).unwrap())).await;
                }
            }
        }
        drop(listener);
        let _ = fs::remove_file(socket);
    });
    shutdown
}

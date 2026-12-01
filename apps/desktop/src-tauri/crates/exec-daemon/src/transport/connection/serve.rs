//! Lifecycle of one already-authenticated connection.

use std::io;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::capabilities::SessionControl;
use crate::services::Services;
use crate::supervise::Shutdown;
use crate::transport::connection::model::{
    AuthenticatedConnection, ConnectionControls, ConnectionIo, FrameContext,
};
use crate::transport::connection::outbound::{
    channels, flush_outbound_guarded, send_control, spawn_event_writer, OutboundChannels,
};
use crate::transport::stream::StreamRequests;
use crate::wire::ServerTransportFrame;

const FRAME_POLL_INTERVAL: Duration = Duration::from_millis(20);
const WRITE_TIMEOUT: Duration = Duration::from_secs(3);

/// The public attachment name and sequence for this connection. The client
/// chooses a display/continuation name, but it never controls the event-owner
/// key used by the registry or dispatch.
pub(crate) struct SubscriptionState {
    inner: Mutex<Option<Attachment>>,
}

struct Attachment {
    id: String,
    next_sequence: u64,
}

impl SubscriptionState {
    pub(super) fn new() -> Arc<Self> {
        Arc::new(Self {
            inner: Mutex::new(None),
        })
    }

    pub(crate) fn attach(&self, id: String) -> bool {
        if id.trim().is_empty() || id.len() > 256 {
            return false;
        }
        let Ok(mut state) = self.inner.lock() else {
            return false;
        };
        *state = Some(Attachment {
            id,
            next_sequence: 1,
        });
        true
    }

    pub(crate) fn next(&self) -> Option<(String, u64)> {
        let Ok(mut state) = self.inner.lock() else {
            return None;
        };
        let attachment = state.as_mut()?;
        let sequence = attachment.next_sequence;
        attachment.next_sequence = attachment.next_sequence.saturating_add(1);
        Some((attachment.id.clone(), sequence))
    }
}

/// Serves both protocol lanes through the same dispatch and bounded queues,
/// independent of whether framing is supplied by a Unix socket or TLS stream.
pub(crate) fn serve_authenticated<I: ConnectionIo>(
    mut io: I,
    services: Services,
    authenticated: AuthenticatedConnection,
    shutdown: Arc<Shutdown>,
) -> io::Result<()> {
    let cleanup_consumer = services
        .runtime
        .block_on(services.worktree_cleanup.open_consumer());
    io.set_write_timeout(Some(WRITE_TIMEOUT))?;
    let connection_id = authenticated.connection_id.clone();
    let subscriber = services.subscribers.register(&authenticated.subscriber_id);
    let OutboundChannels {
        session_ends_tx,
        session_ends_rx,
        controls_tx,
        controls_rx,
        events_tx,
        events_rx,
    } = channels();
    let terminal_delivery_failed = Arc::new(AtomicBool::new(false));
    let controls: Arc<dyn SessionControl> = Arc::new(ConnectionControls {
        controls: controls_tx.clone(),
        session_ends: session_ends_tx.clone(),
        terminal_delivery_failed: terminal_delivery_failed.clone(),
    });
    send_control(
        &controls_tx,
        &ServerTransportFrame::AuthAck {
            connection_id: connection_id.clone(),
        },
    )?;

    let bind_account_session = authenticated.class.binds_account_session();
    if bind_account_session {
        services.session.bind(
            connection_id.clone(),
            authenticated
                .initial_principal
                .clone()
                .map(crate::wire::WirePrincipal::into_verified),
            authenticated.session_epoch,
            controls,
        );
    }

    let subscription = SubscriptionState::new();
    let event_writer = spawn_event_writer(events_tx, subscriber.clone(), subscription.clone());
    let stream_requests = StreamRequests::new();
    let jobs = super::requests::start_request_workers(
        services.clone(),
        controls_tx.clone(),
        shutdown.clone(),
        stream_requests.clone(),
        cleanup_consumer.clone(),
    );
    io.set_read_timeout(Some(FRAME_POLL_INTERVAL))?;

    let context = FrameContext {
        controls: &controls_tx,
        session_ends: &session_ends_tx,
        terminal_delivery_failed: terminal_delivery_failed.clone(),
        jobs: &jobs,
        services: &services,
        connection_id: &connection_id,
        subscriber_id: &authenticated.subscriber_id,
        principal: authenticated.principal,
        class: authenticated.class,
        shutdown: shutdown.as_ref(),
        stream_requests: stream_requests.as_ref(),
    };
    let result = serve_frames(
        &mut io,
        &context,
        &session_ends_rx,
        &controls_rx,
        &events_rx,
        subscription.as_ref(),
        terminal_delivery_failed.as_ref(),
    );

    // Connection teardown: running requests see their flag set and queued ones never start.
    stream_requests.cancel_all();
    drop(jobs);
    if bind_account_session {
        services.session.unbind(&connection_id);
    }
    services.app_tools.detach(&connection_id);
    let _ = services
        .store
        .mark_external_mcp_work_owner_lost(&connection_id, services.now_ms());
    services
        .subscribers
        .unregister_if_same(&authenticated.subscriber_id, &subscriber);
    let _ = event_writer.join();
    result
}

fn serve_frames<I: ConnectionIo>(
    io: &mut I,
    context: &FrameContext<'_>,
    session_ends: &mpsc::Receiver<super::model::OutboundFrame>,
    controls: &mpsc::Receiver<super::model::OutboundFrame>,
    events: &mpsc::Receiver<super::model::OutboundFrame>,
    subscription: &SubscriptionState,
    terminal_delivery_failed: &AtomicBool,
) -> io::Result<()> {
    let permits_owner = |owner: &crate::subscribers::EventOwner| {
        context.services.accounts.permits(&owner.user_id)
            && context.services.session.permits_user_event(
                context.connection_id,
                &owner.user_id,
                owner.session_epoch,
            )
    };
    let mut stream_ready = false;
    while !context.shutdown.is_requested() {
        flush_outbound_guarded(
            io,
            session_ends,
            controls,
            events,
            terminal_delivery_failed,
            permits_owner,
        )?;
        if terminal_delivery_failed.load(Ordering::Acquire) {
            return Err(io::Error::new(
                io::ErrorKind::BrokenPipe,
                "terminal agent-session release could not be delivered",
            ));
        }
        match io.read_value() {
            Ok(Some(frame)) => {
                stream_ready = super::frames::handle(frame, context, stream_ready, subscription)?;
            }
            Ok(None) => return Ok(()),
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::TimedOut
                        | io::ErrorKind::WouldBlock
                        | io::ErrorKind::Interrupted
                ) => {}
            Err(error) => return Err(error),
        }
    }
    flush_outbound_guarded(
        io,
        session_ends,
        controls,
        events,
        terminal_delivery_failed,
        permits_owner,
    )
}

/// Drains the daemon after a listener stops accepting new connections.
pub(crate) fn drain(
    services: &Services,
    background: Option<tokio::runtime::Runtime>,
    mut engine: Option<crate::loop_engine::LoopEngine>,
    mut owner: crate::boot::shutdown_owner::ShutdownOwner,
) {
    services.worktree_cleanup.stop();
    // Keep Tokio alive until owned passes and their blocking writers finish.
    let joined = owner.join(
        engine.as_mut().map(|engine| &mut engine.workers),
        Duration::from_secs(5),
    );
    crate::supervise::drain(services);
    match owner.finish(joined, &services.store, services.now_ms()) {
        Ok(true) => {
            tracing::info!(target: "execd", "Loop writers stopped and storage checkpointed")
        }
        Ok(false) => {
            tracing::warn!(target: "execd", "clean Loop shutdown could not be established")
        }
        Err(_error) => {
            tracing::warn!(target: "execd", "clean Loop shutdown evidence could not be saved")
        }
    }
    if let Some(background) = background {
        background.shutdown_timeout(Duration::from_secs(2));
    }
}

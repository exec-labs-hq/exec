//! Shared race between a review turn, stop, and deadline.

use super::*;

/// is a lost review rather than a silent success.
pub(super) async fn wait_for_turn(
    watcher: Option<UnboundedReceiver<ReviewSessionSignal>>,
    stop: oneshot::Receiver<()>,
) -> Result<(), ReviewReason> {
    let Some(mut watcher) = watcher else {
        return Err(ReviewReason::SessionLost);
    };
    tokio::select! {
        biased;
        _ = stop => Err(ReviewReason::Stopped),
        signal = watcher.recv() => match signal {
            Some(ReviewSessionSignal::TurnCompleted) => Ok(()),
            // A review session has no surface, so a question nobody can answer
            // is a dead end rather than something to wait ten minutes for.
            Some(ReviewSessionSignal::NeedsAttention) | Some(ReviewSessionSignal::TurnFailed) => {
                Err(ReviewReason::SessionLost)
            }
            None => Err(ReviewReason::SessionLost),
        },
        _ = tokio::time::sleep(RUN_DEADLINE) => Err(ReviewReason::TimedOut),
    }
}

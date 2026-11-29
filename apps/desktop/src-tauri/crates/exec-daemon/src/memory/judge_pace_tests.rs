use super::*;

const STEP: Duration = Duration::from_secs(3);

#[tokio::test(start_paused = true)]
async fn the_first_request_goes_at_once_and_later_ones_are_spaced() {
    let pacer = Pacer::new(STEP, MAX_WAIT);
    let start = Instant::now();
    pacer.wait_turn().await.unwrap();
    assert_eq!(start.elapsed(), Duration::ZERO);
    pacer.wait_turn().await.unwrap();
    assert_eq!(start.elapsed(), STEP);
    pacer.wait_turn().await.unwrap();
    assert_eq!(start.elapsed(), STEP * 2);
}

#[tokio::test(start_paused = true)]
async fn an_idle_period_does_not_bank_a_burst() {
    let pacer = Pacer::new(STEP, MAX_WAIT);
    pacer.wait_turn().await.unwrap();
    tokio::time::advance(Duration::from_secs(60)).await;
    let start = Instant::now();
    pacer.wait_turn().await.unwrap();
    pacer.wait_turn().await.unwrap();
    assert_eq!(
        start.elapsed(),
        STEP,
        "after a long rest the first goes at once and the second waits one step"
    );
}

#[tokio::test(start_paused = true)]
async fn a_request_too_far_back_in_the_queue_is_refused_and_takes_no_slot() {
    let pacer = Pacer::new(STEP, Duration::from_secs(6));
    // Each call reserves its slot before it waits, so abandoning the wait leaves the slot taken.
    for _ in 0..3 {
        let _ = tokio::time::timeout(Duration::from_millis(1), pacer.wait_turn()).await;
    }
    let reserved = *pacer.next.lock().unwrap();
    assert_eq!(pacer.wait_turn().await, Err(JudgeError::RateLimited));
    assert_eq!(
        *pacer.next.lock().unwrap(),
        reserved,
        "a refusal reserves nothing"
    );
}

#[tokio::test(start_paused = true)]
async fn a_zero_interval_never_waits() {
    let pacer = Pacer::new(Duration::ZERO, MAX_WAIT);
    let start = Instant::now();
    for _ in 0..10 {
        pacer.wait_turn().await.unwrap();
    }
    assert_eq!(start.elapsed(), Duration::ZERO);
}

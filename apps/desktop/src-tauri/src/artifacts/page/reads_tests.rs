use std::sync::{Arc, Mutex};

use super::*;

fn enqueue(
    admission: &ReadAdmission,
    request_bytes: usize,
    jobs: &mut Vec<ReadJob>,
    responses: &Arc<Mutex<Vec<StatusCode>>>,
) {
    let responses = responses.clone();
    admission.dispatch(
        request_bytes,
        || super::super::respond::status(StatusCode::OK),
        move |response| responses.lock().unwrap().push(response.status()),
        |job| jobs.push(job),
    );
}

#[test]
fn count_limit_answers_busy_without_scheduling_more_reads() {
    let admission = ReadAdmission::default();
    let responses = Arc::new(Mutex::new(Vec::new()));
    let mut jobs = Vec::new();
    for _ in 0..MAX_READS {
        enqueue(&admission, 0, &mut jobs, &responses);
    }
    assert!(responses.lock().unwrap().is_empty());
    enqueue(&admission, 0, &mut jobs, &responses);
    assert_eq!(jobs.len(), MAX_READS);
    assert_eq!(
        *responses.lock().unwrap(),
        [StatusCode::SERVICE_UNAVAILABLE]
    );
    jobs.pop().unwrap()();
    enqueue(&admission, 0, &mut jobs, &responses);
    assert_eq!(jobs.len(), MAX_READS);
}

#[test]
fn aggregate_byte_limit_answers_busy_before_the_count_limit() {
    let admission = ReadAdmission::default();
    let responses = Arc::new(Mutex::new(Vec::new()));
    let mut jobs = Vec::new();
    let reservation = crate::artifacts::files::MAX_FILE_BYTES + MAX_REQUEST_BYTES;
    let capacity = MAX_READ_BYTES / reservation;
    assert!(capacity < MAX_READS);
    for _ in 0..capacity {
        enqueue(&admission, MAX_REQUEST_BYTES, &mut jobs, &responses);
    }
    enqueue(&admission, MAX_REQUEST_BYTES, &mut jobs, &responses);
    assert_eq!(jobs.len(), capacity);
    assert_eq!(
        *responses.lock().unwrap(),
        [StatusCode::SERVICE_UNAVAILABLE]
    );
    // A job abandoned by its executor must release capacity, too.
    drop(jobs.pop());
    enqueue(&admission, MAX_REQUEST_BYTES, &mut jobs, &responses);
    assert_eq!(jobs.len(), capacity);
}

#[test]
fn oversized_request_is_answered_without_a_worker() {
    let admission = ReadAdmission::default();
    let responses = Arc::new(Mutex::new(Vec::new()));
    let mut jobs = Vec::new();
    enqueue(&admission, MAX_REQUEST_BYTES + 1, &mut jobs, &responses);
    assert!(jobs.is_empty());
    assert_eq!(*responses.lock().unwrap(), [StatusCode::PAYLOAD_TOO_LARGE]);
}

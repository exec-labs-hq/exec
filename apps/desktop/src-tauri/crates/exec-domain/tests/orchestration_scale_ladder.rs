//! The scale ladder: 100 items by default, 1,000 after a person raises the budget,
//! in 64-item calls, over the real ledger and service with no machine behind them.

use std::collections::BTreeMap;

use exec_domain::orchestration::delegation_policy::{
    MAX_ACTIVE_WORKERS_IN_RUN, PARENT_WINDOW_DEFAULT, PARENT_WINDOW_MAX,
};
use exec_domain::store::orchestration::{StatusQuery, ROSTER_PAGE_MAX};

mod scale_ladder_support;
use scale_ladder_support::{ladder, BATCH};

#[test]
fn a_hundred_items_run_inside_the_default_window_and_the_budget_is_atomic() {
    let mut ladder = ladder();
    let window = PARENT_WINDOW_DEFAULT as usize;
    let mut sent = 0;
    while sent < 100 {
        let count = BATCH.min(100 - sent);
        let (running, _, left) = ladder.delegate(sent, count, None).unwrap();
        sent += count;
        assert!(running as usize <= window, "{running} running");
        assert_eq!(left, 100 - sent as i64);
    }
    let workers = ladder.count("orchestration_workers");
    let refused = ladder.delegate(100, 1, None).unwrap_err();
    assert_eq!(refused.code, "run_budget_exceeded");
    assert_eq!(
        ladder.count("orchestration_workers"),
        workers,
        "nothing was started"
    );
    assert_eq!(ladder.drain(window), 100, "every item runs exactly once");
    assert!(ladder.live().is_empty());
}

#[test]
fn the_largest_window_and_the_machine_ceiling_hold_at_every_step() {
    let mut ladder = ladder();
    let (running, queued, _) = ladder.delegate(0, BATCH, Some(PARENT_WINDOW_MAX)).unwrap();
    assert!(
        running as usize <= PARENT_WINDOW_MAX as usize
            && running as usize <= MAX_ACTIVE_WORKERS_IN_RUN as usize
    );
    assert_eq!(running + queued, BATCH as i64);
    ladder.drain(PARENT_WINDOW_MAX as usize);
}

#[test]
fn a_thousand_items_queue_page_and_drain_after_the_budget_is_raised() {
    let mut ladder = ladder();
    let now = ladder.tick();
    let (_, budget) = ladder
        .store
        .raise_run_item_budget("user-1", &ladder.run_id, 9_900, now)
        .unwrap()
        .unwrap();
    assert_eq!(budget, 10_000);
    let mut sent = 0;
    while sent < 1_000 {
        let count = BATCH.min(1_000 - sent);
        let (running, _, _) = ladder.delegate(sent, count, None).unwrap();
        sent += count;
        assert!(running as usize <= PARENT_WINDOW_DEFAULT as usize);
    }

    let status = ladder
        .service
        .status(
            "conv-root",
            &StatusQuery {
                roster: true,
                ..StatusQuery::default()
            },
            ladder.clock,
        )
        .unwrap();
    assert!(
        status.roster.is_empty(),
        "above twelve children the roster is a digest"
    );
    let by_state: BTreeMap<_, _> = status
        .digest
        .iter()
        .map(|d| (d.state.clone(), d.count))
        .collect();
    assert_eq!(by_state.values().sum::<i64>(), 1_000, "{by_state:?}");

    let mut seen = std::collections::BTreeSet::new();
    let (mut cursor, mut pages) = (None, 0);
    loop {
        let page = ladder
            .store
            .orchestration_children_page(
                "user-1",
                &ladder.run_id,
                Some("/root"),
                Some("queued"),
                cursor,
                Some(ROSTER_PAGE_MAX),
                ladder.clock,
            )
            .unwrap();
        pages += 1;
        seen.extend(page.children.iter().map(|c| c.path.clone()));
        cursor = page.page;
        if !page.has_more {
            break;
        }
    }
    assert_eq!(
        seen.len() as i64,
        by_state["queued"],
        "every queued child appears exactly once in {pages} pages"
    );
    assert_eq!(ladder.drain(PARENT_WINDOW_DEFAULT as usize), 1_000);
}

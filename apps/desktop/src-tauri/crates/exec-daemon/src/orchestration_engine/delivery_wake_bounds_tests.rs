//! UTF-8 prompt limits preserve complete results and leave overflow for the next turn.

use super::*;
use exec_domain::sessions::spec::MAX_MANAGED_PROMPT_BYTES;

#[test]
fn unicode_results_obey_the_byte_budget_and_leave_the_remainder_pending() {
    let h = setup();
    let out = h
        .service
        .delegate(
            &h.root_conv,
            &DelegateRequest {
                items: vec![
                    item("lead_a", "Research A"),
                    item("lead_b", "Research B"),
                    item("lead_c", "Research C"),
                ],
                window: Some(3),
            },
            NOW,
        )
        .unwrap();
    h.engine.tick(NOW + 1).unwrap();
    park_root(&h);
    let texts: Vec<String> = (0..3)
        .map(|i| format!("finding-{i}: {} end-{i}", "🧪".repeat(3900)))
        .collect();
    let ids: Vec<String> = out
        .receipts
        .iter()
        .zip(&texts)
        .enumerate()
        .map(|(i, (receipt, text))| {
            let cid: String = h.store.lock_connection().unwrap().query_row(
            "SELECT child_conversation_id FROM orchestration_worker_attempts WHERE worker_id = ?1",
            [&receipt.worker_id], |r| r.get(0),
        ).unwrap();
            send_raw(
                &h,
                &cid,
                &result_msg(&format!("unicode-{i}"), text),
                NOW + 2,
            )
        })
        .collect();

    assert_eq!(h.engine.delivery_pump_pass(NOW + 3).unwrap(), 2);
    let prompts = h.managed.prompts.lock().unwrap();
    assert_eq!(prompts.len(), 1);
    assert!(prompts[0].1.len() <= MAX_MANAGED_PROMPT_BYTES);
    assert!(prompts[0].1.contains(&texts[0]));
    assert!(prompts[0].1.contains(&texts[1]));
    assert!(!prompts[0].1.contains("finding-2"));
    drop(prompts);
    assert_eq!(row(&h, &ids[0]).delivered_at_ms, Some(NOW + 3));
    assert_eq!(row(&h, &ids[1]).delivered_at_ms, Some(NOW + 3));
    assert_eq!(row(&h, &ids[2]).delivered_at_ms, None);
    let claim: Option<String> = h
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT claim_token FROM orchestration_messages WHERE message_id = ?1",
            [&ids[2]],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(claim, None);

    park_root(&h);
    assert_eq!(h.engine.delivery_pump_pass(NOW + 4).unwrap(), 1);
    let prompts = h.managed.prompts.lock().unwrap();
    assert_eq!(prompts.len(), 1);
    assert!(prompts[0].1.len() <= MAX_MANAGED_PROMPT_BYTES);
    assert!(prompts[0].1.contains(&texts[2]));
    assert!(!prompts[0].1.contains("finding-0"));
    assert!(!prompts[0].1.contains("finding-1"));
    drop(prompts);
    assert_eq!(row(&h, &ids[2]).delivered_at_ms, Some(NOW + 4));
    assert_eq!(h.engine.delivery_pump_pass(NOW + 5).unwrap(), 0);
}

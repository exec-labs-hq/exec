//! The root conversation of a resumed pursuit chain, defined once.

/// A scalar subquery over the outer `run` alias. It walks `resumes_pursuit_id`
/// through each pursuit's first run only, so it is O(hops) (bounded at 100)
/// however many attempts a pursuit has, and never leaves the Loop or the user.
/// An unbound root falls back to its active start request.
pub(super) const ROOT_PARENT_CONVERSATION: &str = "(WITH RECURSIVE chain(pid,depth) AS (
    SELECT run.pursuit_id,0
    UNION
    SELECT prev.resumes_pursuit_id,chain.depth+1 FROM chain
      JOIN runs prev ON prev.pursuit_id=chain.pid AND prev.user_id=run.user_id AND prev.loop_id=run.loop_id
       AND prev.attempt_no=(SELECT MIN(f.attempt_no) FROM runs f
                            WHERE f.pursuit_id=prev.pursuit_id AND f.user_id=prev.user_id AND f.loop_id=prev.loop_id)
    WHERE prev.resumes_pursuit_id IS NOT NULL AND chain.depth<100)
  SELECT COALESCE(root.parent_conversation_id,(SELECT s.conversation_id FROM agent_start_requests s
           WHERE s.idempotency_key=('loop-run:'||root.id||':'||root.start_attempt) AND s.user_id=root.user_id
             AND s.closed_at_ms IS NULL AND s.stop_requested_at_ms IS NULL AND s.state<>'failed'))
  FROM chain JOIN runs root ON root.pursuit_id=chain.pid AND root.user_id=run.user_id AND root.loop_id=run.loop_id
  ORDER BY chain.depth DESC,root.attempt_no ASC LIMIT 1)";

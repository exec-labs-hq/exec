//! Admission control: global, per-tool, and parked concurrency, never blocking.

use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use exec_mcp_protocol::limits::{MAX_IN_FLIGHT_TOTAL, MAX_PARKED_PER_SESSION, MAX_PARKED_TOTAL};
use exec_mcp_protocol::tool::{ToolClass, ToolDescriptor};

/// Counts running calls. `acquire` answers at once: a full gate means `busy`,
/// never a queue, so an agent is told immediately and backs off.
///
/// Parked calls are counted apart from running ones: an agent waiting for a
/// message holds a parked slot and leaves every in-flight slot to the tools
/// that do work.
#[derive(Default)]
pub(crate) struct Gate {
    total: AtomicUsize,
    per_tool: Mutex<HashMap<String, usize>>,
    parked: Mutex<Parked>,
}

#[derive(Default)]
struct Parked {
    total: usize,
    per_session: HashMap<String, usize>,
}

/// Held for as long as a provider is running one call.
pub(crate) struct Permit {
    gate: Arc<Gate>,
    tool: String,
}

/// Held for as long as a provider keeps one call parked.
pub(crate) struct ParkedPermit {
    gate: Arc<Gate>,
    session: String,
}

/// The admission of one call, in whichever pool its tool draws from. Dropping
/// it frees the slot, which is the only reason it is held.
pub(crate) enum Slot {
    Call(#[allow(dead_code)] Permit),
    Parked(#[allow(dead_code)] ParkedPermit),
}

impl Gate {
    /// Admit a call of `tool` made by `session`, or `None` when its pool is full.
    pub(crate) fn admit(self: &Arc<Self>, session: &str, tool: &ToolDescriptor) -> Option<Slot> {
        match tool.class {
            ToolClass::Call => self.acquire(&tool.name, tool.max_in_flight).map(Slot::Call),
            ToolClass::Parked => self.acquire_parked(session).map(Slot::Parked),
        }
    }

    pub(crate) fn acquire_parked(self: &Arc<Self>, session: &str) -> Option<ParkedPermit> {
        let mut parked = lock(&self.parked);
        let held = parked.per_session.get(session).copied().unwrap_or(0);
        if parked.total >= MAX_PARKED_TOTAL || held >= MAX_PARKED_PER_SESSION {
            return None;
        }
        parked.total += 1;
        *parked.per_session.entry(session.to_owned()).or_insert(0) += 1;
        Some(ParkedPermit {
            gate: self.clone(),
            session: session.to_owned(),
        })
    }

    pub(crate) fn acquire(self: &Arc<Self>, tool: &str, tool_max: Option<u32>) -> Option<Permit> {
        self.total
            .try_update(Ordering::AcqRel, Ordering::Acquire, |running| {
                (running < MAX_IN_FLIGHT_TOTAL).then_some(running + 1)
            })
            .ok()?;
        let mut per_tool = lock(&self.per_tool);
        let running = per_tool.entry(tool.to_owned()).or_insert(0);
        if tool_max.is_some_and(|max| *running >= max as usize) {
            drop(per_tool);
            self.total.fetch_sub(1, Ordering::AcqRel);
            return None;
        }
        *running += 1;
        Some(Permit {
            gate: self.clone(),
            tool: tool.to_owned(),
        })
    }

    #[cfg(test)]
    pub(crate) fn running(&self) -> usize {
        self.total.load(Ordering::Acquire)
    }

    #[cfg(test)]
    pub(crate) fn parked(&self) -> usize {
        lock(&self.parked).total
    }
}

impl Drop for Permit {
    fn drop(&mut self) {
        let mut per_tool = lock(&self.gate.per_tool);
        if let Some(running) = per_tool.get_mut(&self.tool) {
            *running -= 1;
            if *running == 0 {
                per_tool.remove(&self.tool);
            }
        }
        drop(per_tool);
        self.gate.total.fetch_sub(1, Ordering::AcqRel);
    }
}

impl Drop for ParkedPermit {
    fn drop(&mut self) {
        let mut parked = lock(&self.gate.parked);
        parked.total -= 1;
        if let Some(held) = parked.per_session.get_mut(&self.session) {
            *held -= 1;
            if *held == 0 {
                parked.per_session.remove(&self.session);
            }
        }
    }
}

pub(crate) fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use exec_mcp_protocol::tool::{ToolClass, ToolDescriptor};

    use super::Gate;

    #[test]
    fn a_tool_limit_admits_up_to_its_bound_and_frees_on_drop() {
        let gate = Arc::new(Gate::default());
        let first = gate.acquire("browser_read", Some(1)).unwrap();
        assert!(gate.acquire("browser_read", Some(1)).is_none());
        assert!(gate.acquire("browser_open", Some(1)).is_some());
        drop(first);
        assert!(gate.acquire("browser_read", Some(1)).is_some());
        assert_eq!(gate.running(), 0);
    }

    #[test]
    fn the_global_bound_holds() {
        let gate = Arc::new(Gate::default());
        let held: Vec<_> = (0..exec_mcp_protocol::limits::MAX_IN_FLIGHT_TOTAL)
            .map(|index| gate.acquire(&format!("tool_{index}"), None).unwrap())
            .collect();
        assert!(gate.acquire("tool_extra", None).is_none());
        drop(held);
        assert!(gate.acquire("tool_extra", None).is_some());
    }

    #[test]
    fn parked_calls_draw_from_their_own_pool() {
        let gate = Arc::new(Gate::default());
        let in_flight: Vec<_> = (0..exec_mcp_protocol::limits::MAX_IN_FLIGHT_TOTAL)
            .map(|index| gate.acquire(&format!("tool_{index}"), None).unwrap())
            .collect();
        assert!(gate.acquire("tool_extra", None).is_none());

        let parked: Vec<_> = (0..exec_mcp_protocol::limits::MAX_PARKED_TOTAL)
            .map(|index| gate.acquire_parked(&format!("session-{index}")).unwrap())
            .collect();

        assert_eq!(
            gate.running(),
            exec_mcp_protocol::limits::MAX_IN_FLIGHT_TOTAL
        );
        assert_eq!(gate.parked(), exec_mcp_protocol::limits::MAX_PARKED_TOTAL);
        assert!(
            gate.acquire_parked("one-more").is_none(),
            "the pool is bounded"
        );
        drop(parked);
        assert_eq!(gate.parked(), 0);
        drop(in_flight);
    }

    #[test]
    fn a_session_parks_at_most_one_call_and_frees_it_on_drop() {
        let gate = Arc::new(Gate::default());
        let first = gate.acquire_parked("session-a").unwrap();
        assert!(gate.acquire_parked("session-a").is_none());
        let other = gate.acquire_parked("session-b").unwrap();
        drop(first);
        let again = gate.acquire_parked("session-a").unwrap();
        assert_eq!(gate.parked(), 2);
        drop((other, again));
        assert_eq!(gate.parked(), 0);
    }

    #[test]
    fn a_tool_is_admitted_by_its_class() {
        let tool = |class| ToolDescriptor {
            name: "orchestration_wait".into(),
            title: None,
            description: "Waits for a message.".into(),
            input_schema: serde_json::json!({ "type": "object" }),
            effect: exec_mcp_protocol::tool::Effect::Read,
            timeout_ms: None,
            max_in_flight: None,
            class,
            scope: None,
        };
        let gate = Arc::new(Gate::default());
        let call = gate.admit("session-a", &tool(ToolClass::Call)).unwrap();
        assert_eq!((gate.running(), gate.parked()), (1, 0));
        let parked = gate.admit("session-a", &tool(ToolClass::Parked)).unwrap();
        assert_eq!((gate.running(), gate.parked()), (1, 1));
        drop((call, parked));
        assert_eq!((gate.running(), gate.parked()), (0, 0));
    }
}

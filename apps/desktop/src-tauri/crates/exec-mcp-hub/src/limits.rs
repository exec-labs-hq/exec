//! Admission control: global and per-tool concurrency, never blocking.

use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use exec_mcp_protocol::limits::MAX_IN_FLIGHT_TOTAL;

/// Counts running calls. `acquire` answers at once: a full gate means `busy`,
/// never a queue, so an agent is told immediately and backs off.
#[derive(Default)]
pub(crate) struct Gate {
    total: AtomicUsize,
    per_tool: Mutex<HashMap<String, usize>>,
}

/// Held for as long as a provider is running one call.
pub(crate) struct Permit {
    gate: Arc<Gate>,
    tool: String,
}

impl Gate {
    pub(crate) fn acquire(self: &Arc<Self>, tool: &str, tool_max: Option<u32>) -> Option<Permit> {
        self.total
            .fetch_update(Ordering::AcqRel, Ordering::Acquire, |running| {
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

pub(crate) fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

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
}

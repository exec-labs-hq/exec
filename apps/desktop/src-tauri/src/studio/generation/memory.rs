//! Bounded memory for paid generation (contracts 13.3).
//!
//! A separate 2 GiB budget in 64 KiB units. A count-specific reservation is acquired
//! BEFORE reference reads or HTTP and is retained by the real work until it finishes.

use std::sync::Arc;
use std::time::Duration;

use exec_domain::cloud_api::ImageProfile;
use exec_domain::reliability::ServiceError;
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

use super::job::JobKind;
use crate::studio::deadline::Deadline;
use crate::studio::host::errors;

pub(crate) const BUDGET_BYTES: u64 = 2 * 1024 * 1024 * 1024;
pub(crate) const UNIT_BYTES: u64 = 64 * 1024;
pub(crate) const BUDGET_UNITS: u32 = (BUDGET_BYTES / UNIT_BYTES) as u32;
const MIB: u64 = 1024 * 1024;

/// `ceil(3 * (success_json_cap + 48 MiB + count * 50 MiB + refs * 8 MiB) / 64 KiB)`.
/// Counts 1..=4 and at most four references; every product is checked.
pub(crate) fn reservation_units(count: u8, refs: usize) -> Result<u32, ServiceError> {
    if refs > 4 {
        return Err(errors::invalid());
    }
    let success_cap =
        ImageProfile::within(Duration::from_secs(1), count)?.success_max_bytes() as u64;
    let bytes = u64::from(count)
        .checked_mul(50 * MIB)
        .and_then(|outputs| success_cap.checked_add(48 * MIB)?.checked_add(outputs))
        .and_then(|total| total.checked_add(refs as u64 * 8 * MIB))
        .and_then(|total| total.checked_mul(3))
        .ok_or_else(errors::too_large)?;
    let units = bytes.div_ceil(UNIT_BYTES);
    u32::try_from(units)
        .ok()
        .filter(|units| *units <= BUDGET_UNITS)
        .ok_or_else(errors::too_large)
}

/// Audio reserves `3 * (32 MiB + 8 MiB) = 120 MiB` (`1920` 64-KiB units); image uses `reservation_units`.
pub(crate) fn reservation_units_for_kind(
    kind: JobKind,
    count: u8,
    refs: usize,
) -> Result<u32, ServiceError> {
    match kind {
        JobKind::Image => reservation_units(count, refs),
        JobKind::Audio => {
            if count != 1 || refs > 3 {
                return Err(errors::invalid());
            }
            let bytes = 3_u64 * (32 * MIB + 8 * MIB);
            let units = bytes.div_ceil(UNIT_BYTES);
            u32::try_from(units)
                .ok()
                .filter(|units| *units <= BUDGET_UNITS)
                .ok_or_else(errors::too_large)
        }
        JobKind::Transcribe => {
            if count != 0 || refs != 0 {
                return Err(errors::invalid());
            }
            let bytes = 25 * MIB + 8 * MIB;
            let units = bytes.div_ceil(UNIT_BYTES);
            u32::try_from(units)
                .ok()
                .filter(|units| *units <= BUDGET_UNITS)
                .ok_or_else(errors::too_large)
        }
    }
}

pub(crate) struct MemoryBudget {
    semaphore: Arc<Semaphore>,
}

impl MemoryBudget {
    pub(crate) fn new() -> Self {
        Self {
            semaphore: Arc::new(Semaphore::new(BUDGET_UNITS as usize)),
        }
    }

    /// Waits only within the job's original deadline. Timing out dispatches nothing.
    pub(crate) async fn reserve(
        &self,
        units: u32,
        deadline: Deadline,
    ) -> Result<OwnedSemaphorePermit, ServiceError> {
        self.reserve_for_kind(units, deadline, JobKind::Image).await
    }

    pub(crate) async fn reserve_for_kind(
        &self,
        units: u32,
        deadline: Deadline,
        kind: JobKind,
    ) -> Result<OwnedSemaphorePermit, ServiceError> {
        let wait = deadline.remaining(kind.deadline())?;
        tokio::time::timeout(wait, self.semaphore.clone().acquire_many_owned(units))
            .await
            .map_err(|_| errors::timeout())?
            .map_err(|_| errors::unavailable())
    }

    #[cfg(test)]
    pub(crate) fn available_units(&self) -> usize {
        self.semaphore.available_permits()
    }
}

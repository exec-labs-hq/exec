use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, OnceLock, Weak};
use std::time::Duration;

use tokio::sync::{Mutex, OwnedSemaphorePermit, Semaphore};

use crate::reliability::ServiceError;

static WRITERS: OnceLock<Mutex<HashMap<PathBuf, Weak<Semaphore>>>> = OnceLock::new();

pub(super) struct WriteOwner {
    _permit: OwnedSemaphorePermit,
}

impl WriteOwner {
    pub(super) async fn acquire(path: PathBuf) -> Result<Self, ServiceError> {
        let semaphore = {
            // The brief catalog lock is bounded separately. Contention on an
            // unrelated repository must not falsely report this repository busy.
            let mut writers = tokio::time::timeout(
                Duration::from_millis(100),
                WRITERS.get_or_init(Mutex::default).lock(),
            )
            .await
            .map_err(|_| busy())?;
            writers.retain(|_, value| value.strong_count() > 0);
            if let Some(existing) = writers.get(&path).and_then(Weak::upgrade) {
                existing
            } else {
                if writers.len() >= 32 {
                    return Err(busy());
                }
                let semaphore = Arc::new(Semaphore::new(1));
                writers.insert(path, Arc::downgrade(&semaphore));
                semaphore
            }
        };
        // No write queue: only the current owner is admitted. A waiter owns the
        // permit until physical settlement even if its renderer disappears.
        let permit = semaphore.try_acquire_owned().map_err(|_| busy())?;
        Ok(Self { _permit: permit })
    }
}

fn busy() -> ServiceError {
    ServiceError::new(
        "repository_busy",
        "Another source control action is running. Try again when it finishes.",
        true,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn shared_repository_admission_is_exclusive_and_releases() {
        let path = PathBuf::from(format!("test-{}", uuid::Uuid::new_v4()));
        let first = WriteOwner::acquire(path.clone()).await.unwrap();
        assert_eq!(
            WriteOwner::acquire(path.clone()).await.err().unwrap().code,
            "repository_busy"
        );
        let other = WriteOwner::acquire(PathBuf::from(format!("other-{}", uuid::Uuid::new_v4())))
            .await
            .unwrap();
        drop(other);
        drop(first);
        assert!(WriteOwner::acquire(path).await.is_ok());
    }
}

use std::fmt;

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

const MAX_PREFIX_BYTES: usize = 32;

/// A safe prefix for a repository-visible Goal key.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct KeyPrefix(String);

impl KeyPrefix {
    pub fn parse(value: &str) -> Result<Self, KeyPrefixError> {
        if value.is_empty() || value.len() > MAX_PREFIX_BYTES {
            return Err(KeyPrefixError::InvalidLength);
        }
        if !value
            .bytes()
            .all(|byte| byte.is_ascii_uppercase() || byte.is_ascii_digit())
        {
            return Err(KeyPrefixError::InvalidCharacter);
        }
        Ok(Self(value.to_owned()))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

/// A repository-visible, monotonic Goal key such as `EXE-14`.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct GoalKey(String);

impl GoalKey {
    pub fn from_sequence(prefix: &KeyPrefix, sequence: i64) -> Result<Self, KeyAllocationError> {
        if sequence <= 0 {
            return Err(KeyAllocationError::InvalidSequence);
        }
        Ok(Self(format!("{}-{sequence}", prefix.as_str())))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    pub fn into_inner(self) -> String {
        self.0
    }
}

impl AsRef<str> for GoalKey {
    fn as_ref(&self) -> &str {
        self.as_str()
    }
}

impl fmt::Display for GoalKey {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.as_str())
    }
}

/// Why a key prefix cannot safely form a repository-visible key.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeyPrefixError {
    InvalidLength,
    InvalidCharacter,
}

impl fmt::Display for KeyPrefixError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let message = match self {
            Self::InvalidLength => "Goal key prefix has an invalid length",
            Self::InvalidCharacter => "Goal key prefix contains an invalid character",
        };
        formatter.write_str(message)
    }
}

impl std::error::Error for KeyPrefixError {}

/// Why a Goal key could not be allocated.
#[derive(Debug)]
pub enum KeyAllocationError {
    Database(rusqlite::Error),
    InvalidSequence,
}

impl fmt::Display for KeyAllocationError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Database(error) => error.fmt(formatter),
            Self::InvalidSequence => formatter.write_str("Goal key sequence is invalid"),
        }
    }
}

impl std::error::Error for KeyAllocationError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Database(error) => Some(error),
            Self::InvalidSequence => None,
        }
    }
}

/// Allocate the next repository-visible key inside the caller's transaction.
///
/// The caller must insert its Goal in the same `BEGIN IMMEDIATE` transaction.
/// That serializes writers so a second window observes the committed key before
/// calculating its own value, and keys are never reused after a committed Goal.
pub fn next_goal_key(
    connection: &Connection,
    repository_id: &str,
    prefix: &KeyPrefix,
) -> Result<GoalKey, KeyAllocationError> {
    let sequence: i64 = connection
        .query_row(
            "SELECT COALESCE(MAX(CAST(substr(key, ?2) AS INTEGER)), 0) + 1 \
             FROM goals WHERE repository_id = ?1 AND key LIKE ?3",
            params![
                repository_id,
                i64::try_from(prefix.as_str().len() + 2)
                    .map_err(|_| KeyAllocationError::InvalidSequence)?,
                format!("{}-%", prefix.as_str()),
            ],
            |row| row.get(0),
        )
        .map_err(KeyAllocationError::Database)?;
    GoalKey::from_sequence(prefix, sequence)
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Barrier};
    use std::thread;
    use std::time::Duration;

    use rusqlite::{Connection, TransactionBehavior};

    use super::*;

    fn create_goal_table(connection: &Connection) {
        connection
            .execute_batch(
                "CREATE TABLE goals(
                   repository_id TEXT NOT NULL,
                   key TEXT NOT NULL,
                   UNIQUE(repository_id, key)
                 );",
            )
            .unwrap();
    }

    #[test]
    fn allocates_from_the_highest_existing_sequence_per_repository() {
        let mut connection = Connection::open_in_memory().unwrap();
        create_goal_table(&connection);
        connection
            .execute(
                "INSERT INTO goals(repository_id, key) VALUES(?1, ?2)",
                params!["repository-a", "EXE-14"],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO goals(repository_id, key) VALUES(?1, ?2)",
                params!["repository-b", "EXE-99"],
            )
            .unwrap();
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .unwrap();

        let key = next_goal_key(
            &transaction,
            "repository-a",
            &KeyPrefix::parse("EXE").unwrap(),
        )
        .unwrap();

        assert_eq!(key.as_str(), "EXE-15");
    }

    #[test]
    fn concurrent_creates_receive_distinct_keys() {
        let root = std::env::temp_dir().join(format!("exec-goal-key-{}", uuid::Uuid::new_v4()));
        let database = root.join("goals.sqlite3");
        std::fs::create_dir_all(&root).unwrap();
        create_goal_table(&Connection::open(&database).unwrap());
        let barrier = Arc::new(Barrier::new(2));
        let mut joins = Vec::new();

        for _ in 0..2 {
            let database = database.clone();
            let barrier = Arc::clone(&barrier);
            joins.push(thread::spawn(move || {
                let mut connection = Connection::open(database).unwrap();
                connection.busy_timeout(Duration::from_secs(2)).unwrap();
                barrier.wait();
                let transaction = connection
                    .transaction_with_behavior(TransactionBehavior::Immediate)
                    .unwrap();
                let key = next_goal_key(
                    &transaction,
                    "repository-a",
                    &KeyPrefix::parse("EXE").unwrap(),
                )
                .unwrap();
                transaction
                    .execute(
                        "INSERT INTO goals(repository_id, key) VALUES(?1, ?2)",
                        params!["repository-a", key.as_str()],
                    )
                    .unwrap();
                transaction.commit().unwrap();
                key
            }));
        }

        let mut keys = joins
            .into_iter()
            .map(|join| join.join().unwrap().into_inner())
            .collect::<Vec<_>>();
        keys.sort();
        std::fs::remove_dir_all(root).unwrap();

        assert_eq!(keys, ["EXE-1", "EXE-2"]);
    }

    #[test]
    fn rejects_prefixes_that_could_change_the_key_query() {
        for candidate in ["", "exe", "EXE_", "EXE%"] {
            assert!(KeyPrefix::parse(candidate).is_err(), "{candidate}");
        }
    }
}

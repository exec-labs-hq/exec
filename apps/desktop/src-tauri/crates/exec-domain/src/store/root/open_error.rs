use super::super::*;

#[derive(Debug)]
pub enum StoreOpenError {
    Preflight(migrations::MigrationPreflightError),
    Database(String),
    Io(std::io::Error),
}

impl std::fmt::Display for StoreOpenError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Preflight(error) => write!(formatter, "{error}"),
            Self::Database(_) | Self::Io(_) => {
                write!(formatter, "Exec could not update its local data.")
            }
        }
    }
}

impl std::error::Error for StoreOpenError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Preflight(error) => Some(error),
            Self::Io(error) => Some(error),
            Self::Database(_) => None,
        }
    }
}

impl StoreOpenError {
    pub fn diagnostic(&self) -> String {
        match self {
            Self::Preflight(error) => format!("preflight: {error:?}"),
            Self::Database(error) => format!("database: {error}"),
            Self::Io(error) => format!("filesystem: {error}"),
        }
    }
}

use std::time::Duration;

use serde::{Deserialize, Serialize};

const MIN_DAYS: u16 = 30;
const MAX_DAYS: u16 = 360;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "u16", into = "u16")]
pub struct BackupInterval(u16);

impl BackupInterval {
    pub(super) fn duration(self) -> Duration {
        Duration::from_secs(u64::from(self.0) * 24 * 60 * 60)
    }
}

impl Default for BackupInterval {
    fn default() -> Self {
        Self(MIN_DAYS)
    }
}

impl TryFrom<u16> for BackupInterval {
    type Error = &'static str;

    fn try_from(days: u16) -> Result<Self, Self::Error> {
        if (MIN_DAYS..=MAX_DAYS).contains(&days) && days.is_multiple_of(MIN_DAYS) {
            Ok(Self(days))
        } else {
            Err("backup interval must be a multiple of 30 days from 30 to 360")
        }
    }
}

impl From<BackupInterval> for u16 {
    fn from(interval: BackupInterval) -> Self {
        interval.0
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BackupPreferences {
    pub enabled: bool,
    pub interval_days: BackupInterval,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backup_preferences_only_accept_the_supported_intervals() {
        for days in (30..=360).step_by(30) {
            let interval = serde_json::from_value::<BackupInterval>(days.into()).unwrap();
            assert_eq!(serde_json::to_value(interval).unwrap(), days);
        }
        for invalid in ["-1", "0", "29", "31", "360.5", "361", "390", "\"30\""] {
            assert!(serde_json::from_str::<BackupInterval>(invalid).is_err());
        }
    }
}

//! Typed allowlist for JSONL usage fields. Unknown transcript fields deserialize as IgnoredAny.

use std::fmt;

use serde::de::{IgnoredAny, MapAccess, SeqAccess, Visitor};
use serde::{Deserialize, Deserializer};

use super::MAX_DATABASE_DIRECTORY_BYTES;

#[derive(Default)]
pub struct ProjectedText {
    pub value: Option<String>,
    pub invalid: bool,
}

impl<'de> Deserialize<'de> for ProjectedText {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        struct TextVisitor;

        impl<'de> Visitor<'de> for TextVisitor {
            type Value = ProjectedText;

            fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str("bounded text metadata")
            }

            fn visit_borrowed_str<E>(self, value: &'de str) -> Result<Self::Value, E>
            where
                E: serde::de::Error,
            {
                Ok(project_text(value.to_string()))
            }

            fn visit_str<E>(self, value: &str) -> Result<Self::Value, E>
            where
                E: serde::de::Error,
            {
                Ok(project_text(value.to_string()))
            }

            fn visit_string<E>(self, value: String) -> Result<Self::Value, E>
            where
                E: serde::de::Error,
            {
                Ok(project_text(value))
            }

            fn visit_unit<E>(self) -> Result<Self::Value, E>
            where
                E: serde::de::Error,
            {
                Ok(ProjectedText {
                    value: None,
                    invalid: true,
                })
            }

            fn visit_bool<E>(self, _: bool) -> Result<Self::Value, E>
            where
                E: serde::de::Error,
            {
                Ok(ProjectedText {
                    value: None,
                    invalid: true,
                })
            }

            fn visit_i64<E>(self, _: i64) -> Result<Self::Value, E>
            where
                E: serde::de::Error,
            {
                Ok(ProjectedText {
                    value: None,
                    invalid: true,
                })
            }

            fn visit_u64<E>(self, _: u64) -> Result<Self::Value, E>
            where
                E: serde::de::Error,
            {
                Ok(ProjectedText {
                    value: None,
                    invalid: true,
                })
            }

            fn visit_f64<E>(self, _: f64) -> Result<Self::Value, E>
            where
                E: serde::de::Error,
            {
                Ok(ProjectedText {
                    value: None,
                    invalid: true,
                })
            }

            fn visit_seq<A>(self, mut seq: A) -> Result<Self::Value, A::Error>
            where
                A: SeqAccess<'de>,
            {
                while seq.next_element::<IgnoredAny>()?.is_some() {}
                Ok(ProjectedText {
                    value: None,
                    invalid: true,
                })
            }

            fn visit_map<A>(self, mut map: A) -> Result<Self::Value, A::Error>
            where
                A: MapAccess<'de>,
            {
                while map.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
                Ok(ProjectedText {
                    value: None,
                    invalid: true,
                })
            }
        }

        deserializer.deserialize_any(TextVisitor)
    }
}

fn project_text(value: String) -> ProjectedText {
    if value.len() > MAX_DATABASE_DIRECTORY_BYTES {
        ProjectedText {
            value: None,
            invalid: true,
        }
    } else {
        ProjectedText {
            value: Some(value),
            invalid: false,
        }
    }
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct JsonlRecordProjection {
    #[serde(rename = "type")]
    pub record_type: ProjectedText,
    pub timestamp: ProjectedText,
    pub id: ProjectedText,
    #[serde(rename = "requestId")]
    pub request_id: ProjectedText,
    pub model: ProjectedText,
    pub payload: Option<JsonlPayload>,
    pub message: Option<JsonlMessage>,
    pub usage: Option<JsonlUsage>,
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct JsonlPayload {
    pub response_id: ProjectedText,
    pub model: ProjectedText,
    pub usage: Option<JsonlUsage>,
    pub state: Option<JsonlState>,
    pub turn_context: Option<JsonlModel>,
    pub collaboration_mode: Option<JsonlCollaborationMode>,
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct JsonlState {
    pub model: ProjectedText,
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct JsonlModel {
    pub model: ProjectedText,
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct JsonlCollaborationMode {
    pub settings: Option<JsonlModel>,
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct JsonlMessage {
    pub id: ProjectedText,
    pub role: ProjectedText,
    pub model: ProjectedText,
    pub usage: Option<JsonlUsage>,
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct JsonlUsage {
    pub input: Option<u64>,
    pub input_tokens: Option<u64>,
    pub output: Option<u64>,
    pub output_tokens: Option<u64>,
    #[serde(rename = "cacheRead")]
    pub cache_read: Option<u64>,
    #[serde(rename = "cacheWrite")]
    pub cache_write: Option<u64>,
    pub cached_input_tokens: Option<u64>,
    pub cache_read_input_tokens: Option<u64>,
    pub cache_write_input_tokens: Option<u64>,
    pub cache_creation_input_tokens: Option<u64>,
    pub cache_creation: Option<JsonlCacheCreation>,
    pub reasoning: Option<u64>,
    pub reasoning_output_tokens: Option<u64>,
    #[serde(rename = "totalTokens")]
    pub total_tokens_camel: Option<u64>,
    pub total_tokens: Option<u64>,
    pub total: Option<u64>,
    pub cost: Option<JsonlCost>,
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct JsonlCacheCreation {
    pub ephemeral_1h_input_tokens: Option<u64>,
    pub ephemeral_5m_input_tokens: Option<u64>,
}

#[derive(Deserialize)]
#[serde(untagged)]
pub enum JsonlCost {
    Amount(f64),
    Details(JsonlCostDetails),
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct JsonlCostDetails {
    pub total: Option<f64>,
}

impl JsonlCost {
    pub fn amount(&self) -> Option<f64> {
        match self {
            Self::Amount(value) => Some(*value),
            Self::Details(details) => details.total,
        }
    }
}

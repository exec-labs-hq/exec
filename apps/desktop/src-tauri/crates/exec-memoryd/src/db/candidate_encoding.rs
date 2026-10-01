//! Canonical, unquoted names for candidate enum columns.

use serde::Serialize;

pub fn enum_name(value: impl Serialize) -> String {
    serde_json::to_value(value)
        .expect("candidate enum serializes")
        .as_str()
        .expect("candidate enum is a string")
        .to_owned()
}

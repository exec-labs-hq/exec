//! JSON-RPC 2.0 messages as MCP uses them.

use serde_json::{json, Map, Value};

/// Standard and Exec-reserved JSON-RPC error codes.
pub mod code {
    pub const PARSE_ERROR: i64 = -32700;
    pub const INVALID_REQUEST: i64 = -32600;
    pub const METHOD_NOT_FOUND: i64 = -32601;
    pub const INVALID_PARAMS: i64 = -32602;
    pub const INTERNAL_ERROR: i64 = -32603;
    /// Exec is not running, or the session could not be served.
    pub const UNAVAILABLE: i64 = -32000;
}

/// One well-formed message received from a peer.
#[derive(Debug, Clone, PartialEq)]
pub enum Incoming {
    Request {
        id: Value,
        method: String,
        params: Value,
    },
    Notification {
        method: String,
        params: Value,
    },
    /// A reply to a request this side sent.
    Response {
        id: Value,
    },
}

/// Why a line is not a message this side can act on.
#[derive(Debug, Clone, PartialEq)]
pub enum Invalid {
    /// Not JSON at all: answer with a parse error and a null id.
    NotJson,
    /// JSON, but not a single JSON-RPC 2.0 message. `id` is echoed when it
    /// could be read, so the peer can match the error to its request.
    NotMessage { id: Option<Value> },
}

/// Classify one line. Batches are refused: MCP 2025-06-18 removed them.
pub fn parse(bytes: &[u8]) -> Result<Incoming, Invalid> {
    let value: Value = serde_json::from_slice(bytes).map_err(|_| Invalid::NotJson)?;
    let Value::Object(mut object) = value else {
        return Err(Invalid::NotMessage { id: None });
    };
    let id = object.remove("id");
    let valid_id = id.as_ref().is_some_and(is_valid_id);
    if object.get("jsonrpc").and_then(Value::as_str) != Some("2.0") {
        return Err(Invalid::NotMessage {
            id: id.filter(is_valid_id),
        });
    }
    match (object.remove("method"), id) {
        (Some(Value::String(method)), None) => Ok(Incoming::Notification {
            method,
            params: params_of(&mut object),
        }),
        (Some(Value::String(method)), Some(id)) if valid_id => Ok(Incoming::Request {
            id,
            method,
            params: params_of(&mut object),
        }),
        (None, Some(id))
            if valid_id && (object.contains_key("result") || object.contains_key("error")) =>
        {
            Ok(Incoming::Response { id })
        }
        (_, id) => Err(Invalid::NotMessage {
            id: id.filter(is_valid_id),
        }),
    }
}

fn is_valid_id(id: &Value) -> bool {
    id.is_string() || id.is_i64() || id.is_u64()
}

fn params_of(object: &mut Map<String, Value>) -> Value {
    object
        .remove("params")
        .unwrap_or_else(|| Value::Object(Map::new()))
}

/// A stable map key for a request id, so `1` and `"1"` stay distinct.
pub fn id_key(id: &Value) -> String {
    id.to_string()
}

pub fn request(id: &Value, method: &str, params: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params })
}

pub fn notification(method: &str, params: Value) -> Value {
    json!({ "jsonrpc": "2.0", "method": method, "params": params })
}

pub fn success(id: &Value, result: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "result": result })
}

pub fn failure(id: &Value, code: i64, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::{id_key, parse, Incoming, Invalid};

    fn bytes(value: serde_json::Value) -> Vec<u8> {
        serde_json::to_vec(&value).unwrap()
    }

    #[test]
    fn classifies_requests_notifications_and_responses() {
        let request = parse(&bytes(json!({"jsonrpc":"2.0","id":7,"method":"ping"}))).unwrap();
        assert_eq!(
            request,
            Incoming::Request {
                id: json!(7),
                method: "ping".into(),
                params: json!({})
            }
        );
        let notification = parse(&bytes(
            json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
        ))
        .unwrap();
        assert!(matches!(notification, Incoming::Notification { .. }));
        let response = parse(&bytes(json!({"jsonrpc":"2.0","id":"a","result":{}}))).unwrap();
        assert_eq!(response, Incoming::Response { id: json!("a") });
    }

    #[test]
    fn refuses_what_is_not_one_valid_message() {
        assert_eq!(parse(b"{nope"), Err(Invalid::NotJson));
        assert_eq!(
            parse(&bytes(json!([{"jsonrpc":"2.0","id":1,"method":"ping"}]))),
            Err(Invalid::NotMessage { id: None })
        );
        assert_eq!(
            parse(&bytes(json!({"id":3,"method":"ping"}))),
            Err(Invalid::NotMessage { id: Some(json!(3)) })
        );
        assert_eq!(
            parse(&bytes(json!({"jsonrpc":"2.0","id":null,"method":"ping"}))),
            Err(Invalid::NotMessage { id: None })
        );
    }

    #[test]
    fn id_keys_keep_numbers_and_strings_apart() {
        assert_ne!(id_key(&json!(1)), id_key(&json!("1")));
    }
}

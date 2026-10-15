use super::schema_fields::{id, ids, name, number, object};
use serde_json::{json, Value};

pub(super) fn schema() -> Value {
    let variants = [
        variant("group", json!({"ids":ids(2),"name":name()}), &["ids"]),
        variant("ungroup", json!({"ids":ids(1)}), &["ids"]),
        variant(
            "reparent",
            json!({"ids":ids(1),"parent_id":id()}),
            &["ids", "parent_id"],
        ),
        variant("clone", json!({"ids":ids(1)}), &["ids"]),
        variant("delete", json!({"ids":ids(1)}), &["ids"]),
        variant(
            "rename",
            json!({"ids":ids(1),"name":name()}),
            &["ids", "name"],
        ),
        variant(
            "move",
            json!({"ids":ids(1),"x":number(None,None),"y":number(None,None)}),
            &["ids", "x", "y"],
        ),
    ];
    json!({"type":"object","oneOf":variants})
}

fn variant(action: &str, mut fields: Value, required: &[&str]) -> Value {
    fields["action"] = json!({"const":action});
    fields["canvas"] = id();
    fields["run_id"] = id();
    let mut required = required.to_vec();
    required.extend(["action", "canvas"]);
    object(fields, &required)
}

use super::schema_fields::{choices, id, name, object, string};
use serde_json::{json, Value};

pub(super) fn schema() -> Value {
    let value_type = choices(&["COLOR", "FLOAT", "STRING", "BOOLEAN"]);
    json!({"type":"object","oneOf":[
        object(json!({"canvas":id(),"action":{"const":"list"},"type":value_type}), &["canvas","action"]),
        object(json!({"canvas":id(),"action":{"const":"create"},"name":name(),
            "type":value_type,"collection_id":id(),"value":string(1024*1024,false),"run_id":id()}), &["canvas","action","name","type"]),
        object(json!({"canvas":id(),"action":{"const":"set"},"id":id(),"mode":id(),
            "value":string(1024*1024,false),"run_id":id()}), &["canvas","action","id","mode","value"]),
        object(json!({"canvas":id(),"action":{"const":"bind"},"node_id":id(),"field":name(),
            "variable_id":id(),"run_id":id()}), &["canvas","action","node_id","field","variable_id"]),
        object(json!({"canvas":id(),"action":{"const":"unbind"},"node_id":id(),
            "field":name(),"run_id":id()}), &["canvas","action","node_id","field"])
    ]})
}

use crate::studio::host::errors;
use exec_domain::reliability::ServiceError;
use serde_json::{json, Map, Value};

pub(super) fn args(input: &Map<String, Value>, page: Option<&str>) -> Result<Value, ServiceError> {
    let mut args = Map::new();
    if page.is_none() && (input.contains_key("ids") || input.contains_key("region")) {
        return Err(errors::invalid());
    }
    if let Some(page) = page {
        args.insert("pageId".into(), json!(page));
    }
    if let Some(value) = input.get("id") {
        if !value.as_str().is_some_and(id) {
            return Err(errors::invalid());
        }
        args.insert("nodeId".into(), value.clone());
    }
    if let Some(value) = input.get("ids") {
        if args.contains_key("nodeId")
            || !value.as_array().is_some_and(|ids| {
                (1..=100).contains(&ids.len())
                    && ids.iter().all(|value| value.as_str().is_some_and(id))
            })
        {
            return Err(errors::invalid());
        }
        args.insert("nodeIds".into(), value.clone());
    }
    if let Some(value) = input.get("region") {
        let Some(region) = value.as_object().filter(|map| map.len() == 4) else {
            return Err(errors::invalid());
        };
        for (field, min, max) in [
            ("x", -1_000_000.0, 1_000_000.0),
            ("y", -1_000_000.0, 1_000_000.0),
            ("width", 0.001, 2_000_000.0),
            ("height", 0.001, 2_000_000.0),
        ] {
            if !region
                .get(field)
                .and_then(Value::as_f64)
                .is_some_and(|n| (min..=max).contains(&n))
            {
                return Err(errors::invalid());
            }
        }
        args.insert("region".into(), value.clone());
    }
    let side = match input.get("max_side") {
        Some(value) => value
            .as_u64()
            .filter(|size| (1..=2048).contains(size))
            .ok_or_else(errors::invalid)?,
        None if args.contains_key("nodeId") || args.contains_key("nodeIds") => 1024,
        None => 2048,
    };
    args.insert("maxSide".into(), json!(side));
    Ok(Value::Object(args))
}

fn id(value: &str) -> bool {
    (1..=128).contains(&value.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn canvas_screenshot_validates_region_and_multi_node_capture() {
        let input = json!({"ids":["1:1","1:2"],"region":{"x":-20,"y":3,"width":300,"height":200}});
        let planned = args(input.as_object().unwrap(), Some("page:2")).unwrap();
        assert_eq!(planned["nodeIds"], input["ids"]);
        assert_eq!(planned["region"], input["region"]);
        assert_eq!(planned["pageId"], "page:2");
        let ambiguous = json!({"id":"1:1","ids":["1:1"]});
        assert!(args(ambiguous.as_object().unwrap(), Some("page:2")).is_err());
        let unbounded = json!({"region":{"x":0,"y":0,"width":0,"height":200}});
        assert!(args(unbounded.as_object().unwrap(), Some("page:2")).is_err());
        assert!(args(input.as_object().unwrap(), None).is_err());
    }
}

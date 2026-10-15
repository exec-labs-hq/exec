//! Strict, bounded presentation rectangles; never document or authority state.
use exec_domain::reliability::ServiceError;
use serde_json::Value;

use crate::studio::host::errors;

const MAX_OBSTACLES: usize = 16;

pub(super) fn validate(
    rect: &Value,
    obstacles: Option<Vec<Value>>,
) -> Result<Vec<Value>, ServiceError> {
    validate_rect(rect)?;
    let obstacles = obstacles.unwrap_or_default();
    if obstacles.len() > MAX_OBSTACLES {
        return Err(errors::invalid());
    }
    for obstacle in &obstacles {
        validate_rect(obstacle)?;
    }
    Ok(obstacles)
}

fn validate_rect(value: &Value) -> Result<(), ServiceError> {
    let rect = value
        .as_object()
        .filter(|rect| rect.len() == 4)
        .ok_or_else(errors::invalid)?;
    for name in ["x", "y", "width", "height"] {
        let number = rect
            .get(name)
            .and_then(Value::as_f64)
            .filter(|number| number.is_finite())
            .ok_or_else(errors::invalid)?;
        if matches!(name, "width" | "height") && number <= 0.0 {
            return Err(errors::invalid());
        }
    }
    for (position, size) in [("x", "width"), ("y", "height")] {
        let extent = rect[position].as_f64().ok_or_else(errors::invalid)?
            + rect[size].as_f64().ok_or_else(errors::invalid)?;
        if !extent.is_finite() {
            return Err(errors::invalid());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn rect() -> Value {
        json!({"x":-100,"y":20,"width":800,"height":600})
    }

    #[test]
    fn omission_and_empty_arrays_clear_and_sixteen_rectangles_are_valid() {
        assert!(validate(&rect(), None).unwrap().is_empty());
        assert!(validate(&rect(), Some(vec![])).unwrap().is_empty());
        let obstacles = vec![rect(); MAX_OBSTACLES];
        assert_eq!(
            validate(&rect(), Some(obstacles.clone())).unwrap(),
            obstacles
        );
    }

    #[test]
    fn malformed_rectangles_and_oversized_arrays_are_refused() {
        for invalid in [
            json!(null),
            json!({"x":0,"y":0,"width":0,"height":1}),
            json!({"x":0,"y":0,"width":1,"height":-1}),
            json!({"x":"0","y":0,"width":1,"height":1}),
            json!({"x":0,"y":0,"width":1,"height":1,"extra":true}),
            json!({"x":1e308,"y":0,"width":1e308,"height":1}),
            json!({"x":0,"y":1e308,"width":1,"height":1e308}),
        ] {
            assert!(validate(&invalid, None).is_err());
            assert!(validate(&rect(), Some(vec![rect(), invalid])).is_err());
        }
        assert!(validate(&rect(), Some(vec![rect(); MAX_OBSTACLES + 1])).is_err());
    }
}

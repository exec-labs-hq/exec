use super::schema_fields::{array, choices, name, number, object};
use serde_json::{json, Value};

pub(super) fn fields() -> Value {
    let mut fill = object(
        json!({"color":name(),"color_end":name(),
        "gradient":choices(&["top-bottom","bottom-top","left-right","right-left"])}),
        &["color"],
    );
    fill["dependentRequired"] = json!({"gradient":["color_end"],"color_end":["gradient"]});
    let stroke = object(
        json!({"color":name(),"weight":number(Some(0.1),None),
        "align":choices(&["INSIDE","CENTER","OUTSIDE"])}),
        &["color"],
    );
    let effect = object(
        json!({
            "type":choices(&["DROP_SHADOW","INNER_SHADOW","FOREGROUND_BLUR","BACKGROUND_BLUR"]),
            "color":name(), "offset_x":number(None,None), "offset_y":number(None,None),
            "radius":number(Some(0.0),None), "spread":number(None,None)
        }),
        &["type"],
    );
    let mut radius = object(
        json!({"radius":number(Some(0.0),None),
        "top_left":number(Some(0.0),None),"top_right":number(Some(0.0),None),
        "bottom_right":number(Some(0.0),None),"bottom_left":number(Some(0.0),None)}),
        &[],
    );
    radius["minProperties"] = json!(1);
    json!({"fills":array(fill,0,Some(100)),"strokes":array(stroke,0,Some(100)),
        "effects":array(effect,0,Some(100)),"radius":{"anyOf":[number(Some(0.0),None),radius]},
        "opacity":number(Some(0.0),Some(1.0))})
}

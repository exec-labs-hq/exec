use serde_json::{json, Value};

pub(super) fn string(maximum: usize, nonempty: bool) -> Value {
    json!({"type":"string", "minLength":usize::from(nonempty), "maxLength":maximum})
}
pub(super) fn id() -> Value {
    string(512, true)
}
pub(super) fn ids(minimum: usize) -> Value {
    let mut schema = array(id(), minimum, Some(100));
    schema["uniqueItems"] = json!(true);
    schema
}
pub(super) fn node_type() -> Value {
    choices(&[
        "FRAME",
        "RECTANGLE",
        "ELLIPSE",
        "TEXT",
        "LINE",
        "STAR",
        "POLYGON",
        "SECTION",
        "GROUP",
        "COMPONENT",
        "INSTANCE",
        "VECTOR",
    ])
}
pub(super) fn name() -> Value {
    string(256, true)
}
pub(super) fn number(minimum: Option<f64>, maximum: Option<f64>) -> Value {
    let mut value = json!({"type":"number"});
    if let Some(minimum) = minimum {
        value["minimum"] = json!(minimum);
    }
    if let Some(maximum) = maximum {
        value["maximum"] = json!(maximum);
    }
    value
}
pub(super) fn integer(minimum: usize, maximum: usize) -> Value {
    json!({"type":"integer","minimum":minimum,"maximum":maximum})
}
pub(super) fn choices(values: &[&str]) -> Value {
    json!({"type":"string","enum":values})
}
pub(super) fn array(items: Value, minimum: usize, maximum: Option<usize>) -> Value {
    let mut value = json!({"type":"array","items":items,"minItems":minimum});
    if let Some(maximum) = maximum {
        value["maxItems"] = json!(maximum);
    }
    value
}
pub(super) fn object(properties: Value, required: &[&str]) -> Value {
    json!({"type":"object","properties":properties,"required":required,"additionalProperties":false})
}
pub(super) fn layout() -> Value {
    object(
        json!({
            "direction":choices(&["HORIZONTAL","VERTICAL"]), "spacing":number(Some(0.0),None),
            "padding":number(Some(0.0),None), "padding_horizontal":number(Some(0.0),None),
            "padding_vertical":number(Some(0.0),None),
            "align":choices(&["MIN","CENTER","MAX","SPACE_BETWEEN"]),
            "counter_align":choices(&["MIN","CENTER","MAX","STRETCH"]),
            "flow_direction":choices(&["AUTO","LTR","RTL"])
        }),
        &[],
    )
}
pub(super) fn child_layout() -> Value {
    object(
        json!({
            "sizing_horizontal":choices(&["FIXED","HUG","FILL"]),
            "sizing_vertical":choices(&["FIXED","HUG","FILL"]), "grow":number(Some(0.0),None),
            "align_self":choices(&["INHERIT","MIN","CENTER","MAX","STRETCH","BASELINE"]),
            "positioning":choices(&["AUTO","ABSOLUTE"])
        }),
        &[],
    )
}
pub(super) fn node_props() -> Value {
    let mut result = layout();
    let fields = result["properties"]
        .as_object_mut()
        .expect("static layout properties");
    let additions = json!({
        "sizing_horizontal":choices(&["FIXED","HUG","FILL"]),
        "sizing_vertical":choices(&["FIXED","HUG","FILL"]), "grow":number(Some(0.0),None),
        "x":number(None,None), "y":number(None,None),
        "width":number(Some(1.0),None), "height":number(Some(1.0),None),
        "opacity":number(Some(0.0),Some(1.0)), "corner_radius":number(Some(0.0),None),
        "visible":{"type":"boolean"}, "text":string(1024 * 1024,false),
        "text_direction":choices(&["AUTO","LTR","RTL"]), "font_size":number(Some(1.0),None),
        "font_weight":number(Some(100.0),Some(900.0)), "name":name(),
        "auto_resize":choices(&["NONE","WIDTH_AND_HEIGHT","HEIGHT","TRUNCATE"])
    });
    fields.extend(
        additions
            .as_object()
            .expect("static node properties")
            .clone(),
    );
    result["minProperties"] = json!(1);
    result
}
pub(super) fn text_style() -> Value {
    let mut style = object(
        json!({
            "font":name(), "size":number(Some(1.0),None), "weight":number(Some(100.0),Some(900.0)),
            "line_height":{"anyOf":[number(Some(0.0),None),{"type":"null"}]},
            "letter_spacing":number(None,None), "align":choices(&["LEFT","CENTER","RIGHT","JUSTIFIED"]),
            "color":name()
        }),
        &[],
    );
    style["minProperties"] = json!(1);
    style
}

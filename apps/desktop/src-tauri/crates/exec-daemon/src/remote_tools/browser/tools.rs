//! Tool descriptors and DOM evaluation scripts for headless `browser_*` tools.

use exec_mcp_protocol::tool::{Effect, ErrorCode, ToolClass, ToolDescriptor, ToolError};
use serde_json::{json, Map, Value};

pub(super) fn sanitize_key(raw: &str) -> String {
    raw.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .take(96)
        .collect()
}

pub(super) fn req_str<'a>(args: &'a Map<String, Value>, k: &str) -> Result<&'a str, ToolError> {
    args.get(k)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| ToolError::new(ErrorCode::InvalidArguments, format!("'{k}' is required.")))
}

pub(super) fn req_tab(args: &Map<String, Value>) -> Result<u32, ToolError> {
    args.get("tab")
        .and_then(Value::as_u64)
        .and_then(|v| u32::try_from(v).ok())
        .filter(|v| *v >= 1)
        .ok_or_else(|| {
            ToolError::new(
                ErrorCode::InvalidArguments,
                "'tab' must be a positive integer.",
            )
        })
}

pub(super) fn page_expression(tool: &str, args: &Map<String, Value>) -> Result<String, ToolError> {
    match tool {
        "browser_read" => Ok(
            "({ title: document.title || '', url: location.href, text: (document.body ? document.body.innerText : '').slice(0, 20000) })"
                .into(),
        ),
        "browser_snapshot" => Ok(
            "(function(){ const els = Array.from(document.querySelectorAll('a,button,input,select,textarea,[role=\"button\"]')).slice(0,100); const out = els.map((el,i)=>{ el.setAttribute('data-exec-ref', String(i+1)); return { ref: i+1, tag: el.tagName.toLowerCase(), text: (el.innerText||el.value||'').trim().slice(0,100) }; }); return { title: document.title||'', url: location.href, elements: out, count: out.length }; })()"
                .into(),
        ),
        "browser_click" => {
            let sel = args
                .get("ref")
                .and_then(Value::as_i64)
                .map(|r| format!("[data-exec-ref=\"{r}\"]"))
                .or_else(|| args.get("selector").and_then(Value::as_str).map(str::to_owned))
                .ok_or_else(|| {
                    ToolError::new(ErrorCode::InvalidArguments, "Provide ref or selector.")
                })?;
            let sj = serde_json::to_string(&sel).unwrap_or_else(|_| "\"\"".into());
            Ok(format!(
                "(function(s){{ const el=document.querySelector(s); if(!el) return {{error:'Element not found.'}}; el.click(); return {{clicked:{{tag:el.tagName.toLowerCase()}}}}; }})({sj})"
            ))
        }
        "browser_type" => {
            let tj = serde_json::to_string(req_str(args, "text")?).unwrap_or_else(|_| "\"\"".into());
            let sel = args
                .get("ref")
                .and_then(Value::as_i64)
                .map(|r| format!("[data-exec-ref=\"{r}\"]"))
                .or_else(|| args.get("selector").and_then(Value::as_str).map(str::to_owned))
                .unwrap_or_else(|| "input,textarea".into());
            let sj = serde_json::to_string(&sel).unwrap_or_else(|_| "\"input\"".into());
            let clear = args.get("clear").and_then(Value::as_bool).unwrap_or(false);
            Ok(format!(
                "(function(s,t,c){{ const el=document.querySelector(s)||document.activeElement; if(!el||!('value' in el)) return {{error:'No editable input.'}}; el.value = (c ? '' : el.value) + t; el.dispatchEvent(new Event('input',{{bubbles:true}})); return {{typed:t}}; }})({sj},{tj},{clear})"
            ))
        }
        "browser_scroll" => {
            let dj =
                serde_json::to_string(req_str(args, "direction")?).unwrap_or_else(|_| "\"down\"".into());
            let amt = args.get("amount").and_then(Value::as_i64).unwrap_or(500);
            Ok(format!(
                "(function(d,a){{ if(d==='down') window.scrollBy(0,a); else if(d==='up') window.scrollBy(0,-a); else if(d==='top') window.scrollTo(0,0); else if(d==='bottom') window.scrollTo(0,document.documentElement.scrollHeight); else return {{error:'Invalid direction.'}}; return {{scrollY:Math.round(window.scrollY)}}; }})({dj},{amt})"
            ))
        }
        "browser_press_key" => {
            let kj = serde_json::to_string(req_str(args, "key")?).unwrap_or_else(|_| "\"Enter\"".into());
            Ok(format!(
                "(function(k){{ const t=document.activeElement||document.body; t.dispatchEvent(new KeyboardEvent('keydown',{{key:k,bubbles:true}})); t.dispatchEvent(new KeyboardEvent('keyup',{{key:k,bubbles:true}})); return {{pressed:k}}; }})({kj})"
            ))
        }
        _ => Err(ToolError::new(ErrorCode::NotFound, "Unknown browser tool.")),
    }
}

pub fn browser_descriptors() -> Vec<ToolDescriptor> {
    let mk = |name: &str, desc: &str, props: Value, req: &[&str], effect: Effect| ToolDescriptor {
        name: name.to_owned(),
        title: None,
        description: desc.to_owned(),
        input_schema: json!({
            "type": "object",
            "properties": props,
            "required": req,
            "additionalProperties": false,
        }),
        effect,
        timeout_ms: Some(30_000),
        max_in_flight: None,
        class: ToolClass::Call,
        scope: None,
    };
    let tab = json!({ "type": "integer", "minimum": 1 });
    vec![
        mk(
            "browser_open",
            "Open an HTTP/HTTPS URL in a new tab.",
            json!({ "url": { "type": "string" } }),
            &["url"],
            Effect::External,
        ),
        mk(
            "browser_tabs",
            "List this chat's open browser tabs.",
            json!({}),
            &[],
            Effect::Read,
        ),
        mk(
            "browser_close",
            "Close one of this chat's browser tabs.",
            json!({ "tab": tab }),
            &["tab"],
            Effect::Write,
        ),
        mk(
            "browser_navigate",
            "Navigate an open tab to an HTTP/HTTPS URL.",
            json!({ "tab": tab, "url": { "type": "string" } }),
            &["tab", "url"],
            Effect::External,
        ),
        mk(
            "browser_read",
            "Read page title, URL, and visible text.",
            json!({ "tab": tab }),
            &["tab"],
            Effect::Read,
        ),
        mk(
            "browser_snapshot",
            "Snapshot visible interactive elements with numbered refs.",
            json!({ "tab": tab }),
            &["tab"],
            Effect::Read,
        ),
        mk(
            "browser_click",
            "Click an element by ref, text, or CSS selector.",
            json!({ "tab": tab, "ref": { "type": "integer" }, "text": { "type": "string" }, "selector": { "type": "string" } }),
            &["tab"],
            Effect::External,
        ),
        mk(
            "browser_type",
            "Type text into an input or textarea.",
            json!({ "tab": tab, "text": { "type": "string" }, "ref": { "type": "integer" }, "selector": { "type": "string" }, "clear": { "type": "boolean" }, "submit": { "type": "boolean" } }),
            &["tab", "text"],
            Effect::External,
        ),
        mk(
            "browser_scroll",
            "Scroll a tab up, down, top, or bottom.",
            json!({ "tab": tab, "direction": { "type": "string", "enum": ["up", "down", "top", "bottom"] }, "amount": { "type": "integer" } }),
            &["tab", "direction"],
            Effect::External,
        ),
        mk(
            "browser_press_key",
            "Press a keyboard key in a tab.",
            json!({ "tab": tab, "key": { "type": "string" } }),
            &["tab", "key"],
            Effect::External,
        ),
    ]
}

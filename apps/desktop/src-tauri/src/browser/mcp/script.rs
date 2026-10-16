/// Build the JavaScript expression that extracts the page title, URL, and visible innerText.
pub(super) fn read_expression(id: &str) -> String {
    let id_json = serde_json::to_string(id).expect("valid JSON");
    format!(
        r#"(function(id){{
    try {{
        return {{
            id: id,
            ok: true,
            title: document.title || '',
            url: location.href,
            text: (document.body ? document.body.innerText : '').slice(0, 20000)
        }};
    }} catch (e) {{
        return {{ id: id, error: String(e && e.message ? e.message : e) }};
    }}
}})({id_json})"#
    )
}

/// Build the JavaScript expression that scans visible interactive elements and assigns
/// numeric references for easy and deterministic targeting.
pub(super) fn snapshot_expression(id: &str) -> String {
    let id_json = serde_json::to_string(id).expect("valid JSON");
    format!(
        r#"(function(id){{
    try {{
        const title = (document.title || '').slice(0, 1024);
        const url = location.href.slice(0, 2048);
        const field = value => typeof value === 'string' ? value.slice(0, 1024) : value;
        const selector = 'a, button, input, select, textarea, [role="button"], [role="link"], [role="checkbox"], [role="tab"], [role="menuitem"], [tabindex]:not([tabindex="-1"])';
        const rawElements = Array.from(document.querySelectorAll(selector));
        const visible = [];
        let ref = 0;
        for (const el of rawElements) {{
            if (ref >= 100) break;
            const rect = el.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) continue;
            const style = window.getComputedStyle(el);
            if (style.visibility === 'hidden' || style.display === 'none' || style.opacity === '0') continue;
            ref += 1;
            el.setAttribute('data-exec-ref', String(ref));
            const tag = el.tagName.toLowerCase();
            const type = el.getAttribute('type') || (tag === 'button' ? 'button' : '');
            // Password values (saved-password fills included) never reach the agent.
            const secret = tag === 'input' && (el.type || '').toLowerCase() === 'password';
            const shown = secret ? (el.value ? '[hidden]' : '') : el.value;
            let text = (el.innerText || shown || el.getAttribute('placeholder') || el.getAttribute('aria-label') || el.getAttribute('title') || '').trim();
            if (text.length > 100) text = text.slice(0, 100) + '...';
            visible.push({{
                ref: ref,
                tag: tag,
                type: type || undefined,
                text: text || undefined,
                id: field(el.id) || undefined,
                name: field(el.name) || undefined,
                href: field(tag === 'a' ? el.getAttribute('href') : undefined) || undefined,
                disabled: el.disabled || el.getAttribute('aria-disabled') === 'true' || undefined,
                value: field(tag === 'input' || tag === 'textarea' ? shown : undefined) || undefined
            }});
        }}
        return {{ id: id, ok: true, title: title, url: url, elements: visible, count: visible.length }};
    }} catch (e) {{
        return {{ id: id, error: String(e && e.message ? e.message : e) }};
    }}
}})({id_json})"#
    )
}

/// Build the JavaScript expression that clicks an element by ref number, text, or selector.
pub(super) fn click_expression(
    id: &str,
    ref_id: Option<i64>,
    text: Option<&str>,
    selector: Option<&str>,
) -> String {
    let id_json = serde_json::to_string(id).expect("valid JSON");
    let ref_json = match ref_id {
        Some(r) => r.to_string(),
        None => "null".to_string(),
    };
    let text_json = match text {
        Some(t) => serde_json::to_string(t).expect("valid JSON"),
        None => "null".to_string(),
    };
    let selector_json = match selector {
        Some(s) => serde_json::to_string(s).expect("valid JSON"),
        None => "null".to_string(),
    };

    format!(
        r#"(function(id, refId, textMatch, cssSelector){{
    try {{
        let el = null;
        if (refId !== null) {{
            el = document.querySelector('[data-exec-ref="' + refId + '"]');
        }} else if (cssSelector !== null) {{
            el = document.querySelector(cssSelector);
        }} else if (textMatch !== null) {{
            const query = textMatch.trim().toLowerCase();
            const candidates = Array.from(document.querySelectorAll('a, button, input[type="button"], input[type="submit"], [role="button"], [role="link"], [tabindex]'));
            for (const c of candidates) {{
                const cText = (c.innerText || c.value || c.getAttribute('aria-label') || '').trim().toLowerCase();
                if (cText === query || cText.includes(query)) {{
                    el = c;
                    break;
                }}
            }}
            if (!el) {{
                const all = Array.from(document.body ? document.body.querySelectorAll('*') : []);
                for (const c of all) {{
                    if (c.children.length === 0) {{
                        const cText = (c.innerText || '').trim().toLowerCase();
                        if (cText === query || cText.includes(query)) {{
                            el = c;
                            break;
                        }}
                    }}
                }}
            }}
        }}

        if (!el) {{
            return {{ id: id, error: 'The requested element could not be found.' }};
        }}
        if (el.disabled || el.getAttribute('aria-disabled') === 'true') {{
            return {{ id: id, error: 'The target element is disabled.' }};
        }}

        if (typeof el.scrollIntoView === 'function') {{
            el.scrollIntoView({{ behavior: 'instant', block: 'center', inline: 'center' }});
        }}
        if (typeof el.focus === 'function') {{
            el.focus();
        }}

        const opts = {{ bubbles: true, cancelable: true, view: window }};
        el.dispatchEvent(new MouseEvent('mousedown', opts));
        el.dispatchEvent(new MouseEvent('mouseup', opts));
        if (typeof el.click === 'function') {{
            el.click();
        }} else {{
            el.dispatchEvent(new MouseEvent('click', opts));
        }}

        return {{
            id: id,
            ok: true,
            clicked: {{
                tag: el.tagName.toLowerCase(),
                text: (el.innerText || ((el.type || '').toLowerCase() === 'password' ? '' : el.value) || '').trim().slice(0, 100),
                href: el.getAttribute('href') || undefined
            }}
        }};
    }} catch (e) {{
        return {{ id: id, error: String(e && e.message ? e.message : e) }};
    }}
}})({id_json}, {ref_json}, {text_json}, {selector_json})"#
    )
}

/// Build the JavaScript expression that types text into an input or textarea.
pub(super) fn type_expression(
    id: &str,
    ref_id: Option<i64>,
    selector: Option<&str>,
    text: &str,
    clear: bool,
    submit: bool,
) -> String {
    let id_json = serde_json::to_string(id).expect("valid JSON");
    let ref_json = match ref_id {
        Some(r) => r.to_string(),
        None => "null".to_string(),
    };
    let selector_json = match selector {
        Some(s) => serde_json::to_string(s).expect("valid JSON"),
        None => "null".to_string(),
    };
    let text_json = serde_json::to_string(text).expect("valid JSON");
    let clear_json = if clear { "true" } else { "false" };
    let submit_json = if submit { "true" } else { "false" };

    format!(
        r#"(function(id, refId, cssSelector, textToType, shouldClear, shouldSubmit){{
    try {{
        let el = null;
        if (refId !== null) {{
            el = document.querySelector('[data-exec-ref="' + refId + '"]');
        }} else if (cssSelector !== null) {{
            el = document.querySelector(cssSelector);
        }} else {{
            el = document.activeElement;
            if (!el || el === document.body) {{
                el = document.querySelector('input:not([type="hidden"]):not([disabled]), textarea:not([disabled])');
            }}
        }}

        if (!el) {{
            return {{ id: id, error: 'No editable element was found to type into.' }};
        }}
        if (el.disabled || el.readOnly) {{
            return {{ id: id, error: 'The target element is read-only or disabled.' }};
        }}

        if (typeof el.scrollIntoView === 'function') {{
            el.scrollIntoView({{ behavior: 'instant', block: 'center', inline: 'center' }});
        }}
        if (typeof el.focus === 'function') {{
            el.focus();
        }}

        const isInput = 'value' in el;
        if (isInput) {{
            if (shouldClear) {{
                el.value = '';
                el.dispatchEvent(new Event('input', {{ bubbles: true }}));
            }}
            el.value = (shouldClear ? '' : el.value) + textToType;
            el.dispatchEvent(new Event('input', {{ bubbles: true }}));
            el.dispatchEvent(new Event('change', {{ bubbles: true }}));
        }} else if (el.isContentEditable) {{
            if (shouldClear) {{
                el.innerText = '';
                el.dispatchEvent(new Event('input', {{ bubbles: true }}));
            }}
            el.innerText = (shouldClear ? '' : el.innerText) + textToType;
            el.dispatchEvent(new Event('input', {{ bubbles: true }}));
        }} else {{
            return {{ id: id, error: 'The target element cannot accept text input.' }};
        }}

        if (shouldSubmit) {{
            const keyOpts = {{ key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }};
            el.dispatchEvent(new KeyboardEvent('keydown', keyOpts));
            el.dispatchEvent(new KeyboardEvent('keypress', keyOpts));
            el.dispatchEvent(new KeyboardEvent('keyup', keyOpts));
            if (el.form) {{
                if (typeof el.form.requestSubmit === 'function') {{
                    el.form.requestSubmit();
                }} else if (typeof el.form.submit === 'function') {{
                    el.form.submit();
                }}
            }}
        }}

        return {{
            id: id,
            ok: true,
            typed: textToType,
            value: (el.type || '').toLowerCase() === 'password' ? '[hidden]' : (el.value || el.innerText || '').slice(0, 200),
            submitted: shouldSubmit
        }};
    }} catch (e) {{
        return {{ id: id, error: String(e && e.message ? e.message : e) }};
    }}
}})({id_json}, {ref_json}, {selector_json}, {text_json}, {clear_json}, {submit_json})"#
    )
}

/// Build the JavaScript expression that scrolls the page.
pub(super) fn scroll_expression(id: &str, direction: &str, amount: i64) -> String {
    let id_json = serde_json::to_string(id).expect("valid JSON");
    let dir_json = serde_json::to_string(direction).expect("valid JSON");

    format!(
        r#"(function(id, direction, amount){{
    try {{
        const delta = amount > 0 ? amount : 500;
        if (direction === 'down') {{
            window.scrollBy({{ top: delta, left: 0, behavior: 'instant' }});
        }} else if (direction === 'up') {{
            window.scrollBy({{ top: -delta, left: 0, behavior: 'instant' }});
        }} else if (direction === 'top') {{
            window.scrollTo({{ top: 0, left: 0, behavior: 'instant' }});
        }} else if (direction === 'bottom') {{
            window.scrollTo({{ top: document.documentElement.scrollHeight, left: 0, behavior: 'instant' }});
        }} else {{
            return {{ id: id, error: 'Unsupported scroll direction.' }};
        }}
        return {{
            id: id,
            ok: true,
            scrollX: Math.round(window.scrollX),
            scrollY: Math.round(window.scrollY),
            maxScrollY: Math.round(Math.max(0, document.documentElement.scrollHeight - window.innerHeight))
        }};
    }} catch (e) {{
        return {{ id: id, error: String(e && e.message ? e.message : e) }};
    }}
}})({id_json}, {dir_json}, {amount})"#
    )
}

/// Build the JavaScript expression that dispatches a keyboard key event.
pub(super) fn press_key_expression(id: &str, key: &str) -> String {
    let id_json = serde_json::to_string(id).expect("valid JSON");
    let key_json = serde_json::to_string(key).expect("valid JSON");

    format!(
        r#"(function(id, key){{
    try {{
        const target = document.activeElement || document.body;
        const opts = {{ key: key, code: key, bubbles: true, cancelable: true, view: window }};
        target.dispatchEvent(new KeyboardEvent('keydown', opts));
        target.dispatchEvent(new KeyboardEvent('keypress', opts));
        target.dispatchEvent(new KeyboardEvent('keyup', opts));
        if (key === 'Enter' && target.form) {{
            if (typeof target.form.requestSubmit === 'function') {{
                target.form.requestSubmit();
            }} else if (typeof target.form.submit === 'function') {{
                target.form.submit();
            }}
        }}
        return {{
            id: id,
            ok: true,
            key: key,
            target: target.tagName.toLowerCase()
        }};
    }} catch (e) {{
        return {{ id: id, error: String(e && e.message ? e.message : e) }};
    }}
}})({id_json}, {key_json})"#
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn read_expression_contains_id_and_bounds() {
        let script = read_expression("test-read-id");
        assert!(script.contains("test-read-id"));
        assert!(script.contains("slice(0, 20000)"));
    }

    #[test]
    fn snapshot_expression_contains_id_and_selector() {
        let script = snapshot_expression("test-snap-id");
        assert!(script.contains("test-snap-id"));
        assert!(script.contains("data-exec-ref"));
        assert!(script.contains("getBoundingClientRect"));
    }

    #[test]
    fn agent_scripts_never_return_password_values() {
        let snapshot = snapshot_expression("1");
        assert!(snapshot.contains("'password'") && snapshot.contains("[hidden]"));
        assert!(!snapshot.contains("? el.value : undefined"));
        let typed = type_expression("1", None, None, "x", false, false);
        assert!(typed.contains("=== 'password' ? '[hidden]'"));
    }

    #[test]
    fn click_expression_escapes_input_cleanly() {
        let script = click_expression("test-click-id", Some(42), Some("Submit \"Form\""), None);
        assert!(script.contains("test-click-id"));
        assert!(script.contains("42"));
        assert!(script.contains(r#"Submit \"Form\""#));
    }

    #[test]
    fn type_expression_escapes_and_flags_options() {
        let script = type_expression(
            "test-type-id",
            None,
            Some("input.q"),
            "hello\nworld",
            true,
            true,
        );
        assert!(script.contains("test-type-id"));
        assert!(script.contains("input.q"));
        assert!(script.contains(r#"hello\nworld"#));
        assert!(script.contains("true, true"));
    }

    #[test]
    fn scroll_expression_handles_directions() {
        let script = scroll_expression("test-scroll-id", "down", 600);
        assert!(script.contains("test-scroll-id"));
        assert!(script.contains(r#""down""#));
        assert!(script.contains("600"));
    }

    #[test]
    fn press_key_expression_dispatches_keyboard_events() {
        let script = press_key_expression("test-key-id", "Enter");
        assert!(script.contains("test-key-id"));
        assert!(script.contains(r#""Enter""#));
        assert!(script.contains("KeyboardEvent"));
    }
}

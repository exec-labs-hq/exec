use std::process::Command;

use super::script;

pub(super) fn run_node(setup: &str, expression: &str, assertions: &str) {
    let source = format!(
        "const assert = require('node:assert/strict');\n{setup}\nconst result = {expression};\n{assertions}"
    );
    let output = Command::new("node")
        .args(["-e", &source])
        .output()
        .expect("Node is required for browser script behavior tests");
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
}

#[test]
fn one_click_runs_one_handler_and_one_default_action() {
    let setup = r#"
let calls = 0, defaults = 0;
global.MouseEvent = class extends Event {};
global.window = {};
const button = new EventTarget();
Object.assign(button, {
  tagName: 'BUTTON', innerText: 'Run', disabled: false,
  getAttribute() { return null; },
  click() { if (this.dispatchEvent(new MouseEvent('click', { cancelable: true }))) defaults++; }
});
button.addEventListener('click', () => calls++);
global.document = { querySelector: () => button };
"#;
    run_node(
        setup,
        &script::click_expression("test", None, None, Some("button")),
        "assert.equal(result.ok, true); assert.equal(calls, 1); assert.equal(defaults, 1);",
    );
}

#[test]
fn cancelling_the_click_prevents_its_default_action() {
    let setup = r#"
let calls = 0, defaults = 0;
global.MouseEvent = class extends Event {};
global.window = {};
const button = new EventTarget();
Object.assign(button, {
  tagName: 'BUTTON', innerText: 'Run', disabled: false,
  getAttribute() { return null; },
  click() { if (this.dispatchEvent(new MouseEvent('click', { cancelable: true }))) defaults++; }
});
button.addEventListener('click', event => { calls++; event.preventDefault(); });
global.document = { querySelector: () => button };
"#;
    run_node(
        setup,
        &script::click_expression("test", None, None, Some("button")),
        "assert.equal(result.ok, true); assert.equal(calls, 1); assert.equal(defaults, 0);",
    );
}

#[test]
fn snapshots_bound_large_element_fields() {
    let setup = r#"
const huge = 'x'.repeat(1000000);
const input = {
  tagName: 'INPUT', type: 'text', id: huge, name: huge, value: huge,
  getAttribute() { return null; }, setAttribute() {},
  getBoundingClientRect() { return { width: 100, height: 20 }; }
};
global.window = { getComputedStyle: () => ({}) };
global.document = { title: 'Page', querySelectorAll: () => [input] };
global.location = { href: 'exec-page://test/index.html' };
"#;
    run_node(
        setup,
        &script::snapshot_expression("test"),
        "assert.equal(result.count, 1); assert.ok(Buffer.byteLength(JSON.stringify(result)) < 16000);",
    );
}

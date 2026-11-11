//! MCP tool descriptors and agent guidance for Exec Artifacts.
use exec_mcp_protocol::tool::{Effect, ToolClass, ToolDescriptor};
use serde_json::{json, Value};

pub const PREFIX: &str = "artifact_";
const TOOL_TIMEOUT_MS: u64 = 30_000;

pub const INSTRUCTIONS: &str = concat!(
    "artifact_* tools let you explain or visualize something as an HTML page in Exec's Artifacts tab, ",
    "which renders live beside the chat and keeps every version. ",
    "Use one when a picture beats prose (a diagram, flow, comparison, report, or dashboard), or when the user asks for one. ",
    "Read the exec-artifacts-guide skill first for when to use it and how to check it. ",
    "To make one: ",
    "1. Call `artifact_open` with `create: { title: \"...\" }` to start a draft and show it beside the chat. The result has an `artifactId`; use it as `artifact` in every other call. ",
    "   Drafts become part of the repository (`artifacts/<folder>/`) only when the person saves them. ",
    "2. Call `artifact_write` with `files: { \"index.html\": \"...\" }` (one self-contained file with inline CSS and JS; add files only when needed) and a concise `summary`. ",
    "   Every `artifact_write` or `artifact_patch` creates an immutable version and refreshes the tab. Use `delete` to remove files. ",
    "   Limits: 64 files, 2 MiB per file, 5 MiB total, UTF-8 text only. For images use inline SVG or data URIs. ",
    "3. The page runs sandboxed with no network and no access to Exec. Do not load scripts, styles, fonts, or images from CDNs or other sites; write or inline everything. ",
    "   Relative `<link>`, `<script src>`, `<img>`, ES modules, and `fetch('data/...')` for files in the artifact all work. ",
    "4. Page contract (there is no `window.execArtifact`): ",
    "   - Style from `<html data-exec-theme=\"dark|light\">`. It updates live, and an `exec:theme` event fires on `window`. ",
    "   - Keep state that must survive a reload (filters, checkboxes) in `localStorage`. It belongs to this artifact within its project, survives new versions and saving, and is intentionally shared with artifact_inspect. Inspection can read and change it; keep reproducible source data in files. ",
    "   - A link with `download` and a Blob or data URL saves a file to the person's Downloads. Web links open in Exec's browser. ",
    "5. After every write, check the real render with `artifact_inspect`: it returns the page text and any `errors` (script errors, blocked loads). ",
    "   Use its `snapshot`, `click`, `type`, and `evaluate` actions to exercise interaction. Never start a local server, and test large inputs with `evaluate` inside the page instead of typing them. ",
    "   Fix problems with `artifact_patch`, then inspect again. Hand over in one or two sentences saying what it shows. Do not paste its source into chat. ",
    "6. To read an artifact, call `artifact_read` for the file list and history, then again with `paths` for specific files. ",
    "   If you lost an `artifactId` (for example after a restart), call `artifact_list`, then `artifact_open` with the id."
);

pub fn descriptors() -> Vec<ToolDescriptor> {
    let tool = |name: &str, description: &str, schema: Value, effect: Effect| ToolDescriptor {
        name: name.to_owned(),
        title: None,
        description: description.to_owned(),
        input_schema: schema,
        effect,
        scope: None,
        timeout_ms: Some(TOOL_TIMEOUT_MS),
        max_in_flight: None,
        class: ToolClass::Call,
    };

    let artifact = || json!({ "type": "string", "description": "The artifactId returned by artifact_open or artifact_list." });
    vec![
        tool(
            "artifact_list",
            "List the artifacts and drafts in the active workspace.",
            json!({ "type": "object", "properties": {}, "additionalProperties": false }),
            Effect::Read,
        ),
        tool(
            "artifact_open",
            "Create a new draft artifact, or open an existing one, and show it in the Artifacts tab beside the chat.",
            json!({
                "type": "object",
                "properties": {
                    "artifact": artifact(),
                    "create": {
                        "type": "object",
                        "properties": {
                            "title": { "type": "string", "description": "Title for the new artifact." },
                            "kind": {
                                "type": "string",
                                "enum": ["artifact", "explanation"],
                                "description": "Default 'artifact'. An 'explanation' is a lesson: write its steps to board.json, and each write is validated."
                            }
                        },
                        "required": ["title"],
                        "additionalProperties": false
                    }
                },
                "additionalProperties": false
            }),
            Effect::Write,
        ),
        tool(
            "artifact_read",
            "Read an artifact. Without `paths` it returns the file list and version history. With `paths` it returns those files' contents (up to 256 KiB total).",
            json!({
                "type": "object",
                "properties": {
                    "artifact": artifact(),
                    "version": { "type": "string", "description": "Optional version id (e.g. 'v1') to read instead of the latest." },
                    "paths": { "type": "array", "maxItems": 16, "items": { "type": "string" }, "description": "Relative file paths whose contents to return." }
                },
                "required": ["artifact"],
                "additionalProperties": false
            }),
            Effect::Read,
        ),
        tool(
            "artifact_write",
            "Write or replace files in an artifact, optionally deleting others, as one new immutable version.",
            json!({
                "type": "object",
                "properties": {
                    "artifact": artifact(),
                    "files": {
                        "type": "object",
                        "description": "Map of relative file paths (e.g. 'index.html', 'styles/app.css', 'scripts/dashboard.js', 'data/metrics.json') to UTF-8 file contents.",
                        "additionalProperties": { "type": "string" }
                    },
                    "delete": { "type": "array", "maxItems": 64, "items": { "type": "string" }, "description": "Relative file paths to remove in the same version." },
                    "summary": { "type": "string", "description": "Change summary (one change per line) for the version history." },
                    "title": { "type": "string", "description": "Optional updated artifact title." }
                },
                "required": ["artifact"],
                "additionalProperties": false
            }),
            Effect::Write,
        ),
        tool(
            "artifact_patch",
            "Apply exact-text edits to one artifact file as one new version. Each `oldText` must match exactly once.",
            json!({
                "type": "object",
                "properties": {
                    "artifact": artifact(),
                    "path": { "type": "string", "description": "Relative file path inside the artifact (e.g. 'index.html')." },
                    "edits": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": { "oldText": { "type": "string" }, "newText": { "type": "string" } },
                            "required": ["oldText", "newText"],
                            "additionalProperties": false
                        }
                    },
                    "summary": { "type": "string", "description": "Summary of changes for version history." }
                },
                "required": ["artifact", "path", "edits"],
                "additionalProperties": false
            }),
            Effect::Write,
        ),
        tool(
            "artifact_inspect",
            "Render the artifact's real page, exactly as the person sees it, and act on it. Every result includes `errors`: script errors, failed loads, and blocked network requests. Actions: `read` (default) returns the title and visible text; `snapshot` lists interactive elements with numbered refs; `click` takes `ref`, `text`, or `selector`; `type` types `text` into `ref` or `selector`; `scroll` takes `direction`; `press_key` takes `key`; `evaluate` runs one JavaScript `expression` in the page and returns its JSON value; `reload` runs the page again from its files.",
            json!({
                "type": "object",
                "properties": {
                    "artifact": artifact(),
                    "version": { "type": "string", "description": "Optional version id (e.g. 'v1') to render instead of the latest." },
                    "action": { "type": "string", "enum": ["read", "snapshot", "click", "type", "scroll", "press_key", "evaluate", "reload"] },
                    "ref": { "type": "integer", "description": "Element number from a `snapshot`, for click or type." },
                    "text": { "type": "string", "description": "For click: the element's visible text. For type: the text to type." },
                    "selector": { "type": "string", "description": "CSS selector, for click or type." },
                    "clear": { "type": "boolean", "description": "For type: clear the field first." },
                    "submit": { "type": "boolean", "description": "For type: press Enter after typing." },
                    "direction": { "type": "string", "enum": ["up", "down", "top", "bottom"], "description": "For scroll." },
                    "amount": { "type": "integer", "description": "For scroll up or down: pixels. Default 500." },
                    "key": { "type": "string", "description": "For press_key, e.g. 'Enter', 'Escape', 'Tab'." },
                    "expression": { "type": "string", "description": "For evaluate: one JavaScript expression (wrap statements in an arrow function you call). Promises are not awaited." }
                },
                "required": ["artifact"],
                "additionalProperties": false
            }),
            // Clicks and typing can change the page's web storage, which Exec keeps.
            Effect::Write,
        ),
    ]
}

#[cfg(test)]
mod tests {
    use super::{descriptors, INSTRUCTIONS, PREFIX};
    use exec_domain::orchestration::skills::skill_files;

    #[test]
    fn every_artifact_tool_descriptor_is_valid_and_prefixed() {
        let tools = descriptors();
        assert_eq!(tools.len(), 6);
        for tool in &tools {
            assert!(tool.name.starts_with(PREFIX), "{}", tool.name);
            tool.validate().unwrap();
        }
    }

    fn artifact_tool_names(text: &str) -> Vec<String> {
        text.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
            .filter(|word| word.starts_with(PREFIX) && word.len() > PREFIX.len())
            .map(str::to_owned)
            .collect()
    }

    /// The guide and the always-injected instructions may name only tools that exist.
    #[test]
    fn the_guide_and_instructions_name_only_real_tools_and_point_to_each_other() {
        let real: Vec<String> = descriptors().into_iter().map(|tool| tool.name).collect();
        let files = skill_files("exec-artifacts-guide").expect("the guide is published with Exec");
        let skill = files
            .iter()
            .find(|file| file.path == "SKILL.md")
            .unwrap()
            .contents;
        assert!(skill.starts_with("---\nname: exec-artifacts-guide\n"));
        assert!(skill.lines().count() < 300);
        for text in [skill, INSTRUCTIONS] {
            for name in artifact_tool_names(text) {
                assert!(real.contains(&name), "{name} is not an artifact tool");
            }
        }
        assert!(INSTRUCTIONS.contains("exec-artifacts-guide"));
    }
}

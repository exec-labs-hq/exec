//! Multi-root discovery of agent and coding skills across .agents and .claude.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::catalog::skills;

/// One discovered skill surfaced to settings and agent coordination.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredSkill {
    pub name: String,
    pub label: String,
    pub description: String,
    pub sources: Vec<String>,
    pub scope: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

#[derive(Deserialize, Default)]
struct CatalogFile {
    skills: Option<Vec<CatalogEntry>>,
}

#[derive(Deserialize, Default)]
struct CatalogEntry {
    name: String,
    #[allow(dead_code)]
    path: Option<String>,
    description: Option<String>,
}

/// Discovers all skills found in `.agents/skills` and `.claude/skills` across
/// the given search roots, combining sources and built-ins.
pub fn discover_all_skills(roots: &[PathBuf]) -> Vec<DiscoveredSkill> {
    let mut map: BTreeMap<String, DiscoveredSkill> = BTreeMap::new();
    let mut catalog_descriptions: BTreeMap<String, String> = BTreeMap::new();

    // 1. Seed built-in product skills
    for built_in in skills() {
        let (name, label, desc) = match built_in.name {
            "exec-orchestrator" => (
                "exec-orchestrator",
                "Orchestrator",
                "How a chat delegates and coordinates worker chats.",
            ),
            "exec-worker" => (
                "exec-worker",
                "Worker",
                "How a delegated worker chat behaves.",
            ),
            "exec-reviewer-guide" => (
                "exec-reviewer-guide",
                "Reviewer guide",
                "How an agent reviews a worktree and records its findings.",
            ),
            "exec-planner-guide" => (
                "exec-planner-guide",
                "Planner guide",
                "Write a detailed plan folder an agent can follow without drifting.",
            ),
            "exec-loops-guide" => (
                "exec-loops-guide",
                "Loops guide",
                "How an agent works one Run of a Loop and reports the result.",
            ),
            "exec-memory-guide" => (
                "exec-memory-guide",
                "Memory guide",
                "Retrieve and remember checked notes in this checkout and personal memory.",
            ),
            "exec-canvas-guide" => (
                "exec-canvas-guide",
                "Canvas guide",
                "Design and edit an Exec Canvas with the canvas tools, and discover the rest of them.",
            ),
            "exec-artifacts-guide" => (
                "exec-artifacts-guide",
                "Artifacts guide",
                "Explain or visualize something with an Exec Artifact and check it before handing it over.",
            ),
            other => (other, other, "Built-in Exec skill."),
        };
        map.insert(
            name.to_string(),
            DiscoveredSkill {
                name: name.to_string(),
                label: label.to_string(),
                description: desc.to_string(),
                sources: Vec::new(),
                scope: "builtin".to_string(),
                path: None,
            },
        );
    }

    // 2. Scan catalog.json files for repo metadata
    for root in roots {
        let catalog_path = root.join(".agents").join("skills").join("catalog.json");
        if let Ok(bytes) = fs::read_to_string(&catalog_path) {
            let entries = if let Ok(file) = serde_json::from_str::<CatalogFile>(&bytes) {
                file.skills.unwrap_or_default()
            } else {
                serde_json::from_str::<Vec<CatalogEntry>>(&bytes).unwrap_or_default()
            };
            for entry in entries {
                if let Some(desc) = entry.description {
                    if !desc.trim().is_empty() {
                        catalog_descriptions.insert(entry.name, desc);
                    }
                }
            }
        }
    }

    // 3. Scan disk folders under .agents/skills and .claude/skills
    for root in roots {
        for (source_label, parent_folder) in [("agents", ".agents"), ("claude", ".claude")] {
            let skills_dir = root.join(parent_folder).join("skills");
            scan_skills_directory(&skills_dir, source_label, &catalog_descriptions, &mut map);
        }
    }

    // Normalize sources: if a built-in skill has no on-disk source yet, list both
    for skill in map.values_mut() {
        if skill.scope == "builtin" && skill.sources.is_empty() {
            skill.sources = vec!["agents".to_string(), "claude".to_string()];
        }
        skill.sources.sort();
        skill.sources.dedup();
    }

    // Sort with built-ins first, then alphabetically by label
    let mut result: Vec<DiscoveredSkill> = map.into_values().collect();
    result.sort_by(|a, b| match (a.scope == "builtin", b.scope == "builtin") {
        (true, false) => std::cmp::Ordering::Less,
        (false, true) => std::cmp::Ordering::Greater,
        _ => a.label.to_lowercase().cmp(&b.label.to_lowercase()),
    });
    result
}

fn scan_skills_directory(
    skills_dir: &Path,
    source_label: &str,
    catalog_descriptions: &BTreeMap<String, String>,
    map: &mut BTreeMap<String, DiscoveredSkill>,
) {
    let Ok(entries) = fs::read_dir(skills_dir) else {
        return;
    };
    for entry in entries.flatten() {
        let file_name = entry.file_name();
        let name = file_name.to_string_lossy();
        if name.starts_with('.') || name == "catalog.json" {
            continue;
        }
        let path = entry.path();
        let is_dir = path.is_dir()
            || path
                .symlink_metadata()
                .map(|m| m.file_type().is_symlink())
                .unwrap_or(false);
        if !is_dir {
            continue;
        }
        let skill_md_path = path.join("SKILL.md");
        let skill_name = name.to_string();

        let (mut doc_name, mut doc_desc, doc_title) = if skill_md_path.is_file() {
            let content = fs::read_to_string(&skill_md_path).unwrap_or_default();
            parse_skill_markdown(&content)
        } else {
            (None, None, None)
        };

        if doc_desc.is_none() {
            if let Some(cat_desc) = catalog_descriptions.get(&skill_name) {
                doc_desc = Some(cat_desc.clone());
            }
        }

        let final_name = doc_name.take().unwrap_or_else(|| skill_name.clone());
        let label = format_label(&final_name, doc_title.as_deref());
        let description = doc_desc.unwrap_or_else(|| "Repository skill.".to_string());
        let relative_path = path.to_string_lossy().to_string();

        if let Some(existing) = map.get_mut(&final_name) {
            if !existing.sources.iter().any(|s| s == source_label) {
                existing.sources.push(source_label.to_string());
            }
            if existing.description == "Repository skill." && description != "Repository skill." {
                existing.description = description;
            }
            if existing.path.is_none() {
                existing.path = Some(relative_path);
            }
        } else {
            map.insert(
                final_name.clone(),
                DiscoveredSkill {
                    name: final_name,
                    label,
                    description,
                    sources: vec![source_label.to_string()],
                    scope: "workspace".to_string(),
                    path: Some(relative_path),
                },
            );
        }
    }
}

/// Parse YAML frontmatter or heading from a skill document.
fn parse_skill_markdown(contents: &str) -> (Option<String>, Option<String>, Option<String>) {
    let mut name = None;
    let mut description = None;
    let mut title = None;

    let trimmed = contents.trim_start();
    let remaining = if let Some(stripped) = trimmed.strip_prefix("---") {
        if let Some(end_idx) = stripped.find("---") {
            let frontmatter = &stripped[..end_idx];
            for line in frontmatter.lines() {
                let line = line.trim();
                if let Some(rest) = line.strip_prefix("name:") {
                    let val = rest.trim().trim_matches('"').trim_matches('\'');
                    if !val.is_empty() {
                        name = Some(val.to_string());
                    }
                } else if let Some(rest) = line.strip_prefix("description:") {
                    let val = rest.trim().trim_matches('"').trim_matches('\'');
                    if !val.is_empty() {
                        description = Some(val.to_string());
                    }
                }
            }
            &stripped[end_idx + 3..]
        } else {
            contents
        }
    } else {
        contents
    };

    for line in remaining.lines() {
        let line = line.trim();
        if title.is_none() && line.starts_with("# ") {
            let t = line[2..].trim();
            let stripped = t.strip_prefix("Skill:").unwrap_or(t).trim();
            title = Some(stripped.to_string());
        } else if description.is_none()
            && !line.is_empty()
            && !line.starts_with('#')
            && !line.starts_with("```")
            && !line.starts_with('-')
        {
            description = Some(line.to_string());
        }
        if title.is_some() && description.is_some() {
            break;
        }
    }

    (name, description, title)
}

fn format_label(name: &str, title: Option<&str>) -> String {
    if let Some(t) = title {
        if !t.trim().is_empty() {
            return t.to_string();
        }
    }
    match name {
        "exec-orchestrator" => "Orchestrator".to_string(),
        "exec-worker" => "Worker".to_string(),
        "exec-reviewer-guide" => "Reviewer guide".to_string(),
        other => other
            .split(['-', '_'])
            .filter(|w| !w.is_empty())
            .map(|w| {
                let (first, rest) = w.split_at(w.char_indices().nth(1).map_or(w.len(), |(i, _)| i));
                format!("{}{}", first.to_uppercase(), rest)
            })
            .collect::<Vec<_>>()
            .join(" "),
    }
}

/// Reads the body of a skill, whether built-in or located in a discovered root.
pub fn find_skill_body(roots: &[PathBuf], name: &str) -> Option<String> {
    if let Some(body) = super::catalog::skill_body(name) {
        return Some(body.to_string());
    }
    for root in roots {
        for parent_folder in [".agents", ".claude"] {
            let path = root
                .join(parent_folder)
                .join("skills")
                .join(name)
                .join("SKILL.md");
            if path.is_file() {
                if let Ok(content) = fs::read_to_string(&path) {
                    return Some(content);
                }
            }
        }
    }
    None
}

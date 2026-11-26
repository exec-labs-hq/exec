//! Settings labels and descriptions for the built-in Exec skills.

/// The `(label, description)` shown for a built-in skill.
pub(super) fn builtin_metadata(name: &str) -> (&str, &str) {
    match name {
        "exec-personal-coordinator" => (
            "Personal coordinator",
            "Keep a personal chat available while helpers carry out independent work.",
        ),
        "exec-swarm-orchestrator" => (
            "Swarm Orchestrator",
            "Coordinate 1 agent or a multi-agent swarm in shared or isolated worktrees over MCP.",
        ),
        "exec-reviewer-guide" => (
            "Reviewer guide",
            "How an agent reviews a worktree and records its findings.",
        ),
        "exec-planner-guide" => (
            "Planner guide",
            "Write a detailed plan folder an agent can follow without drifting.",
        ),
        "exec-loops-guide" => (
            "Loops guide",
            "How an agent works one Run of a Loop and reports the result.",
        ),
        "exec-memory-guide" => (
            "Memory guide",
            "Retrieve and remember checked notes in this checkout and personal memory.",
        ),
        "exec-canvas-guide" => (
            "Canvas guide",
            "Design and edit an Exec Canvas with the canvas tools, and discover the rest of them.",
        ),
        "exec-video-guide" => (
            "Video guide",
            "Make and edit videos in the Exec video editor: plan the film, cut a timeline, write motion graphics, generate music and voice, check real frames and export.",
        ),
        "exec-artifacts-guide" => (
            "Artifacts guide",
            "Explain or visualize something with an Exec Artifact and check it before handing it over.",
        ),
        other => (other, "Built-in Exec skill."),
    }
}

//! Immutable revision preparation, persistence, and cloud payload assembly.

use super::*;

pub fn prepare(
    documents: Vec<PublishDocument>,
    sub_plans: &[PublishSubPlan],
) -> Result<(Vec<PreparedDoc>, String), ServiceError> {
    if documents.is_empty() || documents.len() > MAX_DOCUMENTS {
        return Err(invalid_request());
    }
    let mut prepared = Vec::with_capacity(documents.len());
    let mut paths = std::collections::HashSet::with_capacity(documents.len());
    for doc in documents {
        if !valid_logical_path(&doc.logical_path) || doc.body.len() > MAX_BODY_BYTES {
            return Err(invalid_request());
        }
        if !paths.insert(doc.logical_path.clone()) {
            return Err(invalid_request());
        }
        let is_task = doc.kind == "task";
        let has_id = doc
            .exec_task_id
            .as_deref()
            .map(|s| !s.is_empty())
            .unwrap_or(false);
        if is_task != has_id {
            return Err(invalid_request());
        }
        if !matches!(
            doc.kind.as_str(),
            "plan" | "technical_prd" | "design_prd" | "task"
        ) {
            return Err(invalid_request());
        }
        let digest = digest_hex(doc.body.as_bytes());
        prepared.push(PreparedDoc {
            logical_path: doc.logical_path,
            kind: doc.kind,
            exec_task_id: doc.exec_task_id.filter(|s| !s.is_empty()),
            body: doc.body,
            digest,
        });
    }
    // Positions and ids must be unique: write_revision names each mutable
    // progress file by position, so a duplicate would silently drop a task's
    // check-off file. Enforce it here rather than trusting the caller.
    let mut sub_ids = std::collections::HashSet::with_capacity(sub_plans.len());
    let mut sub_positions = std::collections::HashSet::with_capacity(sub_plans.len());
    for sub in sub_plans {
        if sub.exec_task_id.is_empty()
            || sub.title.is_empty()
            || !matches!(sub.kind.as_str(), "implementation" | "verification")
        {
            return Err(invalid_request());
        }
        if !sub_ids.insert(sub.exec_task_id.as_str()) || !sub_positions.insert(sub.position) {
            return Err(invalid_request());
        }
    }
    // Aggregate digest over the sorted (logical_path, digest) pairs, so the same
    // content always produces the same aggregate regardless of input order.
    let mut sorted: Vec<&PreparedDoc> = prepared.iter().collect();
    sorted.sort_by(|a, b| a.logical_path.cmp(&b.logical_path));
    let mut hasher = Sha256::new();
    for doc in sorted {
        hasher.update(doc.logical_path.as_bytes());
        hasher.update([0u8]);
        hasher.update(doc.digest.as_bytes());
        hasher.update([b'\n']);
    }
    Ok((prepared, to_hex(&hasher.finalize())))
}

/// Write the immutable revision, swap the pointer, and materialize progress.
/// This is the only function that touches disk, and it runs on a blocking
/// thread. It never mutates an existing revision directory.
#[allow(clippy::too_many_arguments)]
pub fn write_revision(
    root: &Path,
    slug: &str,
    plan_id: &str,
    plan_revision_id: &str,
    members: &[PreparedDoc],
    sub_plans: &[PublishSubPlan],
    aggregate_digest: &str,
    tree_hash: &str,
) -> io::Result<()> {
    let base = root.join(".exec").join(GOALS_DIR).join(slug);
    let revisions = base.join("revisions");
    fs::create_dir_all(&revisions)?;

    let revision_dir = revisions.join(plan_revision_id);
    if revision_dir.exists() {
        for doc in members {
            if read_bounded(&revision_dir.join(&doc.logical_path), MAX_BODY_BYTES as u64)?
                != doc.body.as_bytes()
            {
                return Err(io::Error::new(
                    io::ErrorKind::AlreadyExists,
                    "revision bytes do not match",
                ));
            }
        }
    } else {
        // Stage into a temp dir, then atomically rename it into place.
        let staging = revisions.join(format!(".tmp-{plan_revision_id}"));
        if staging.exists() {
            fs::remove_dir_all(&staging)?;
        }
        fs::create_dir_all(&staging)?;
        for doc in members {
            write_file_synced(&staging.join(&doc.logical_path), doc.body.as_bytes())?;
        }
        let manifest = Manifest {
            plan_id: plan_id.to_string(),
            plan_revision_id: plan_revision_id.to_string(),
            slug: slug.to_string(),
            aggregate_digest: aggregate_digest.to_string(),
            tree_hash: tree_hash.to_string(),
            members: members
                .iter()
                .map(|d| ManifestMember {
                    logical_path: d.logical_path.clone(),
                    kind: d.kind.clone(),
                    exec_task_id: d.exec_task_id.clone(),
                    digest: d.digest.clone(),
                })
                .collect(),
            sub_plans: sub_plans
                .iter()
                .map(|s| ManifestSubPlan {
                    exec_task_id: s.exec_task_id.clone(),
                    title: s.title.clone(),
                    position: s.position,
                    kind: s.kind.clone(),
                })
                .collect(),
        };
        let manifest_json = serde_json::to_vec_pretty(&manifest).map_err(io::Error::other)?;
        write_file_synced(&staging.join("manifest.json"), &manifest_json)?;
        fsync_dir(&staging)?;

        fs::rename(&staging, &revision_dir)?;
        fsync_dir(&revisions)?;
    }

    let plan = members
        .iter()
        .find(|member| member.logical_path == "plan.md")
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "revision has no plan"))?;
    replace_file_atomic(&base.join("plan.md"), plan.body.as_bytes())?;

    // Materialize the MUTABLE progress area. Never overwrite an existing progress
    // file, so a reconfirm preserves any check-offs already recorded on disk.
    let progress_tasks = base.join("progress").join("tasks");
    fs::create_dir_all(&progress_tasks)?;
    for sub in sub_plans {
        let file = progress_tasks.join(format!(
            "{:02}-{}.md",
            sub.position + 1,
            sanitize_segment(&sub.exec_task_id)
        ));
        if !file.exists() {
            let line = format!(
                "- [ ] {} <!-- exec:task={} -->\n",
                sub.title, sub.exec_task_id
            );
            write_file_synced(&file, line.as_bytes())?;
        }
    }
    fsync_dir(&progress_tasks)?;

    write_pointer_atomic(&base, plan_revision_id)
}

pub fn sanitize_segment(value: &str) -> String {
    let cleaned: String = value
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect();
    if cleaned.is_empty() {
        "task".to_string()
    } else {
        cleaned
    }
}

pub fn confirm_payload(
    plan_revision_id: &str,
    aggregate_digest: &str,
    tree_hash: &str,
    members: &[PreparedDoc],
    sub_plans: &[PublishSubPlan],
) -> serde_json::Value {
    serde_json::json!({
        "planRevisionId": plan_revision_id,
        "aggregateDigest": aggregate_digest,
        "treeHash": tree_hash,
        "members": members.iter().map(|d| serde_json::json!({
            "logicalPath": d.logical_path,
            "kind": d.kind,
            "execTaskId": d.exec_task_id.clone().unwrap_or_default(),
            "body": d.body,
            "digest": d.digest,
        })).collect::<Vec<_>>(),
        "subPlans": sub_plans.iter().map(|s| serde_json::json!({
            "execTaskId": s.exec_task_id,
            "title": s.title,
            "position": s.position,
            "kind": s.kind,
        })).collect::<Vec<_>>(),
    })
}

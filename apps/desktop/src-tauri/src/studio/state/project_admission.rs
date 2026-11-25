use super::*;

#[cfg(test)]
pub(super) fn admit(
    projects: &mut HashMap<String, Arc<Project>>,
    project: Arc<Project>,
) -> Result<Arc<Project>, ServiceError> {
    admit_checked(projects, project, |_| true).map(|(admitted, _)| admitted)
}

pub(super) fn admit_checked(
    projects: &mut HashMap<String, Arc<Project>>,
    project: Arc<Project>,
    job_idle: impl Fn(&str) -> bool,
) -> Result<(Arc<Project>, Option<String>), ServiceError> {
    let mut evicted = None;
    if let Some(existing) = projects.get(&project.id) {
        if existing.directory != project.directory
            || existing.grant.account_epoch != project.grant.account_epoch
            || existing.grant.actor != project.grant.actor
        {
            return Err(ServiceError::new(
                "conflict",
                "Two folders use the same canvas identity.",
                false,
            ));
        }
        let changed = (existing.root.is_draft()
            && existing.grant.thread_id != project.grant.thread_id)
            || existing.grant.read_only != project.grant.read_only
            || existing.grant.worktree != project.grant.worktree
            || existing.grant.roots != project.grant.roots
            || existing.wiring_dir != project.wiring_dir
            || existing.blob_dir != project.blob_dir
            || existing.root != project.root;
        if !changed {
            return Ok((existing.clone(), None));
        }
        if !existing.idle() || !job_idle(&project.id) {
            return Err(errors::busy());
        }
        projects.remove(&project.id);
        evicted = Some(project.id.clone());
    }
    if projects.len() >= 12 {
        let idle = projects
            .iter()
            .filter(|(id, candidate)| candidate.idle() && job_idle(id))
            .filter_map(|(id, candidate)| candidate.touched.lock().ok().map(|at| (id.clone(), *at)))
            .min_by_key(|(_, at)| *at)
            .map(|(id, _)| id);
        if let Some(id) = idle {
            projects.remove(&id);
            evicted = Some(id);
        } else {
            return Err(errors::busy());
        }
    }
    projects.insert(project.id.clone(), project.clone());
    Ok((project, evicted))
}

/// Removes one project from the registry if nobody holds it. Absent is already released.
pub(super) fn release_idle(
    projects: &mut HashMap<String, Arc<Project>>,
    id: &str,
) -> Result<(), ServiceError> {
    match projects.get(id) {
        Some(project) if !project.idle() => Err(errors::busy()),
        Some(_) => {
            projects.remove(id);
            Ok(())
        }
        None => Ok(()),
    }
}

#[cfg(test)]
mod canvas_tests;
#[cfg(test)]
mod release_tests;
#[cfg(test)]
mod tests;

use super::*;

pub(super) fn admit(
    projects: &mut HashMap<String, Arc<Project>>,
    project: Arc<Project>,
) -> Result<Arc<Project>, ServiceError> {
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
        return Ok(existing.clone());
    }
    if projects.len() >= 12 {
        let idle = projects
            .iter()
            .filter(|(_, candidate)| candidate.idle())
            .filter_map(|(id, candidate)| candidate.touched.lock().ok().map(|at| (id.clone(), *at)))
            .min_by_key(|(_, at)| *at)
            .map(|(id, _)| id);
        if let Some(id) = idle {
            projects.remove(&id);
        } else {
            return Err(errors::busy());
        }
    }
    projects.insert(project.id.clone(), project.clone());
    Ok(project)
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

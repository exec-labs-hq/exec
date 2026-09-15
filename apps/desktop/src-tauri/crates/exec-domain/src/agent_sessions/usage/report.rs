//! Internal component of the usage projection.

use super::*;

mod admission;
mod finalize;

pub struct ReportAccumulator {
    pub targets: Vec<Target>,
    pub targets_by_identity: HashMap<RepositoryIdentity, usize>,
    pub repositories: Vec<RepositoryAccumulator>,
    pub models: HashMap<String, ModelAccumulator>,
    pub sources: Vec<HarnessUsageSource>,
    pub coverage: Vec<IntegrationCoverage>,
    pub lookback_days: u16,
    pub generated_at: i64,
    pub include_unregistered_projects: bool,
}

impl ReportAccumulator {
    pub fn new(
        targets: Vec<Target>,
        lookback_days: u16,
        generated_at: i64,
        include_unregistered_projects: bool,
    ) -> Self {
        let mut targets_by_identity = HashMap::new();
        for (index, target) in targets.iter().enumerate() {
            // A repository identity can be registered only once in a healthy
            // workspace.  If old local state contains a duplicate, count it
            // once rather than duplicating provider usage across projects.
            if let Some(identity) = target.identity {
                targets_by_identity.entry(identity).or_insert(index);
            }
        }
        let repositories = (0..targets.len())
            .map(|_| RepositoryAccumulator::default())
            .collect();
        Self {
            targets,
            targets_by_identity,
            repositories,
            models: HashMap::new(),
            sources: Vec::new(),
            coverage: Vec::new(),
            lookback_days,
            generated_at,
            include_unregistered_projects,
        }
    }

    /// Resolve an exact physical workspace to a report target.
    ///
    /// A current-project request must never widen itself based on a provider
    /// path. All Projects is different: after exact Git identity succeeds, it
    /// may show a path-free local-workspace group without creating or restoring
    /// a repository record.
    pub fn target_index_for_identity(
        &mut self,
        identity: RepositoryIdentity,
        user_id: &str,
    ) -> Option<usize> {
        if let Some(index) = self.targets_by_identity.get(&identity).copied() {
            return Some(index);
        }
        if !self.include_unregistered_projects {
            return None;
        }
        let index = self.targets.len();
        self.targets_by_identity.insert(identity, index);
        self.targets.push(Target {
            repository_id: local_observation_project_id(user_id, identity),
            repository_name: "Local workspace".to_string(),
            identity: Some(identity),
        });
        self.repositories.push(RepositoryAccumulator::default());
        Some(index)
    }
}

use super::*;

impl SessionEffects for DaemonSessionEffects {
    fn now_ms(&self) -> i64 {
        self.clock.now_millis()
    }

    fn requirements(&self, user_id: &str, spec: &AgentStartSpec) -> Result<(), StartFailure> {
        if !self.is_harness_allowed(user_id, spec)? {
            return Err(StartFailure::new(
                PauseCode::AgentUnavailable,
                format!("{} cannot run a Loop here", spec.harness_id),
            ));
        }
        self.check_sandbox_requirements(spec)?;
        let installed = self.store.skill_installations().map_err(internal)?;
        for skill in spec
            .requires
            .iter()
            .filter_map(|need| need.strip_prefix("skill:"))
        {
            if !installed
                .iter()
                .any(|entry| entry.skill_name == skill && entry.state == "installed")
            {
                return Err(StartFailure::new(
                    PauseCode::SkillUnavailable,
                    format!("the {skill} skill is not installed"),
                ));
            }
        }
        Ok(())
    }

    fn repository_path(&self, user_id: &str, repository_id: &str) -> Result<String, StartFailure> {
        Ok(self.repository(user_id, repository_id)?.path)
    }

    fn resolve_base(
        &self,
        user_id: &str,
        repository_id: &str,
        cancel: &CancelToken,
    ) -> Result<ResolvedBase, StartFailure> {
        let repository = self.repository(user_id, repository_id)?;
        workspace::resolve_base(Path::new(&repository.path), &repository.base_branch, cancel)
    }

    fn plan_worktree(
        &self,
        user_id: &str,
        repository_id: &str,
        thread_id: &str,
    ) -> Result<Reservation, StartFailure> {
        if let Some(reserved) = self.plan_sandbox_worktree(user_id, thread_id) {
            return Ok(reserved);
        }
        let repository = self.repository(user_id, repository_id)?;
        let path = allocate_worktree_path(&self.roots, &repository.name, &repository.id, thread_id);
        Ok(Reservation {
            path: path.to_string_lossy().into_owned(),
            branch: thread_id.to_string(),
        })
    }

    fn existing_workspace(
        &self,
        user_id: &str,
        _repository_id: &str,
        thread_id: &str,
        loop_id: Option<&str>,
    ) -> Result<Reservation, StartFailure> {
        let gone =
            |detail: &str| StartFailure::new(PauseCode::WorkspaceRemoved, detail.to_string());
        let thread = match loop_id {
            Some(loop_id) => self
                .store
                .loop_workspace(user_id, thread_id, loop_id)
                .map_err(internal)?
                .ok_or_else(|| gone("the work tree was archived or removed"))?,
            None => self
                .store
                .thread(user_id, thread_id)
                .map_err(internal)?
                .filter(|thread| thread.state == "active")
                .ok_or_else(|| gone("the work tree was archived or removed"))?,
        };
        if !Path::new(&thread.worktree_path).is_dir() {
            return Err(gone("the work tree folder is gone"));
        }
        Ok(Reservation {
            path: thread.worktree_path,
            branch: thread.branch,
        })
    }

    fn verify_worktree(
        &self,
        repository_path: &str,
        reservation: &Reservation,
        base_sha: &str,
    ) -> WorktreeCheck {
        if let Some(checked) = self.verify_sandbox_worktree(reservation, base_sha) {
            return checked;
        }
        workspace::verify_worktree(
            Path::new(repository_path),
            reservation,
            base_sha,
            &CancelToken::default(),
        )
    }

    fn create_worktree(
        &self,
        repository_path: &str,
        reservation: &Reservation,
        base_sha: &str,
        cancel: &CancelToken,
    ) -> Result<(), StartFailure> {
        if let Some(created) =
            self.create_sandbox_worktree(repository_path, reservation, base_sha, cancel)
        {
            return created;
        }
        workspace::create_worktree(Path::new(repository_path), reservation, base_sha, cancel)
    }

    fn scaffold(&self, worktree_path: &str) -> Result<(), StartFailure> {
        exec_domain::exec::scaffold_repository(Path::new(worktree_path))
            .map(|_| ())
            .map_err(|error| StartFailure::new(PauseCode::WorkspaceUnavailable, error.message))
    }

    fn record_thread(
        &self,
        user_id: &str,
        repository_id: &str,
        thread_id: &str,
        title: &str,
        reservation: &Reservation,
        loop_id: Option<&str>,
    ) -> Result<(), StartFailure> {
        let loop_id = loop_id.ok_or_else(|| internal("the start names no Loop"))?;
        let now = self.clock.now_millis() / 1000;
        let thread = Thread {
            loop_info: None,
            id: thread_id.to_string(),
            repository_id: Some(repository_id.to_string()),
            kind: ThreadKind::Repository,
            title: title.to_string(),
            branch: reservation.branch.clone(),
            worktree_path: reservation.path.clone(),
            last_active: now,
            pinned: false,
            created_at: now,
            updated_at: now,
            state: "active".into(),
            archive_commit: None,
            archived_at: None,
        };
        self.store
            .record_loop_workspace(user_id, &thread, loop_id)
            .map_err(internal)
    }

    fn conversation_exists(&self, user_id: &str, conversation_id: &str) -> bool {
        matches!(
            self.store.conversation_binding(user_id, conversation_id),
            Ok(Some(_))
        )
    }

    fn spawn_session(&self, request: &SpawnRequest) -> Result<(), StartFailure> {
        if let Some(folder) = request.plan_folder.as_deref() {
            self.store
                .attach_loop_plan(
                    &request.user_id,
                    &request.thread_id,
                    folder,
                    self.accounts.as_ref(),
                )
                .map_err(|_| {
                    StartFailure::new(
                        PauseCode::WorkspaceUnavailable,
                        "The selected plan is unavailable in this work tree.",
                    )
                })?;
        }
        if let Some(spawned) = self.try_spawn_sandbox(request) {
            return spawned;
        }
        self.runtime
            .block_on(create_thread_conversation_with_capability(
                self.harness.clone(),
                self.tasks.clone(),
                request.user_id.clone(),
                request.thread_id.clone(),
                request.harness_id.clone(),
                request.model_id.clone(),
                request.title.clone(),
                request.conversation_id.clone(),
                request.planning_request.clone(),
                Some(request.capability.clone()),
                None,
            ))
            .map(|_| ())
            .map_err(|error| host_failure(error, PauseCode::AgentSpawnFailed))
    }

    fn prompt_state(&self, user_id: &str, conversation_id: &str) -> PromptState {
        match self.store.conversation_turns(user_id, conversation_id) {
            Ok(turns) if turns.is_empty() => PromptState::NotSent,
            Ok(turns) if turns.len() == 1 => PromptState::Delivered,
            // Anything else, or a ledger that cannot be read, is not Exec's to guess about.
            _ => PromptState::Uncertain,
        }
    }

    fn send_prompt(
        &self,
        user_id: &str,
        conversation_id: &str,
        text: &str,
        effort: Option<&str>,
        _cancel: &CancelToken,
    ) -> Result<(), StartFailure> {
        if let Some(sent) = self.try_send_sandbox_prompt(user_id, conversation_id, text, effort) {
            return sent;
        }
        let send = send_conversation_text(
            self.harness.clone(),
            self.tasks.clone(),
            user_id.to_string(),
            conversation_id.to_string(),
            text.to_string(),
            ContentOrigin::HumanProvided,
            effort.map(str::to_string),
        );
        match self
            .runtime
            .block_on(async { tokio::time::timeout(PROMPT_WAIT, send).await })
        {
            Ok(Ok(())) => Ok(()),
            Ok(Err(error)) => Err(host_failure(error, PauseCode::PromptUncertain)),
            Err(_) => Err(StartFailure::new(
                PauseCode::PromptUncertain,
                "the agent did not confirm the first message in time",
            )),
        }
    }

    fn close_conversation(&self, user_id: &str, conversation_id: &str) -> Result<(), StartFailure> {
        if self.try_close_sandbox(user_id, conversation_id) {
            return Ok(());
        }
        if self
            .store
            .pending_owned_conversation_stop(user_id, conversation_id)
            .map_err(internal)?
        {
            return self
                .runtime
                .block_on(
                    exec_domain::harness_host::runtime::acknowledge_conversation_for_durable_stop(
                        self.harness.clone(),
                        user_id.to_string(),
                        conversation_id.to_string(),
                    ),
                )
                .map(|_| ())
                .map_err(|error| host_failure(error, PauseCode::CloseFailed));
        }
        if !self.conversation_exists(user_id, conversation_id) {
            return Ok(());
        }
        self.runtime
            .block_on(close_conversation_for_archive(
                self.harness.clone(),
                user_id.to_string(),
                conversation_id.to_string(),
            ))
            .map(|_| ())
            .map_err(|error| host_failure(error, PauseCode::CloseFailed))
    }
}

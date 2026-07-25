import { useEffect, useState } from "react";
import type { Project } from "../workspace-model.js";
import { Button } from "@astryxdesign/core/Button";
import { ExecPromptBox } from "../ExecPromptBox.js";
import { useCadence } from "./CadenceProvider.js";
import { PageHeader } from "./cadence-ui.js";

export function CadenceNewWork({
  projects,
  onNavigate,
  onCreateProject,
}: {
  projects: Project[];
  onNavigate: (target: string) => void;
  onCreateProject: () => void;
}): React.JSX.Element {
  const { state } = useCadence();
  const [text, setText] = useState(
    "Add resumable uploads and preserve progress after app restart.",
  );
  const [repositoryId, setRepositoryId] = useState<string | null>(
    projects[0]?.id ?? null,
  );
  const [step, setStep] = useState<"prompt" | "approach" | "cadence">("prompt");

  // Projects can hydrate after first render; keep a sensible default selected.
  useEffect(() => {
    if (repositoryId && projects.some((project) => project.id === repositoryId))
      return;
    setRepositoryId(projects[0]?.id ?? null);
  }, [projects, repositoryId]);

  const repositoryName =
    projects.find((project) => project.id === repositoryId)?.name ?? null;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader
        title="New work"
        subtitle={
          step === "prompt"
            ? "Describe the outcome"
            : step === "approach"
              ? "Choose how to work"
              : "Create cadence task"
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex min-h-full w-full max-w-[640px] flex-col justify-center px-6 py-12">
          {step === "prompt" ? (
            <ExecPromptBox
              layout="home"
              modeLabel="Sonnet 5 Extra"
              submitLabel="Continue"
              placeholder="Describe the outcome you want…"
              value={text}
              onTextChange={setText}
              preserveOnSubmit
              showSubmitButton
              isSubmitDisabled={!repositoryId}
              projectOptions={projects.map((project) => ({
                id: project.id,
                name: project.name,
              }))}
              selectedProjectId={repositoryId}
              onProjectChange={setRepositoryId}
              onCreateProject={onCreateProject}
              onSubmit={() => setStep("approach")}
            />
          ) : step === "approach" ? (
            <div className="space-y-2">
              <button
                onClick={() => onNavigate("live")}
                className="flex w-full items-center gap-4 rounded-xl border border-border bg-card/50 p-4 text-left hover:border-border-strong hover:bg-muted"
              >
                <div className="min-w-0 flex-1">
                  <h2 className="text-[13.5px] font-medium text-foreground">
                    Free flow
                  </h2>
                  <p className="mt-1 text-[12px] text-muted-foreground">
                    Start directly with Exec. No plan or review checkpoints.
                  </p>
                </div>
                <span className="text-[12px] text-foreground">Start →</span>
              </button>
              <button
                onClick={() => setStep("cadence")}
                className="flex w-full items-center gap-4 rounded-xl border border-border bg-card/50 p-4 text-left hover:border-border-strong hover:bg-muted"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <h2 className="text-[13.5px] font-medium text-foreground">
                      Cadence
                    </h2>
                    <span className="text-[9.5px] font-medium uppercase tracking-[0.1em] text-primary">
                      Team
                    </span>
                  </div>
                  <p className="mt-1 text-[12px] text-muted-foreground">
                    One concise plan, teammate review, verification, and merge
                    approval.
                  </p>
                </div>
                <span className="text-[12px] text-foreground">Select →</span>
              </button>
            </div>
          ) : (
            <div>
              <div className="border-y border-border py-4">
                <p className="text-[15px] font-medium text-foreground">
                  {text}
                </p>
                <p className="mt-1 text-[11.5px] text-muted-foreground">
                  {repositoryName}
                </p>
              </div>
              <div className="mt-6">
                <label className="text-[11px] font-medium text-muted-foreground">
                  Required reviewer
                </label>
                <div className="mt-2 flex items-center gap-3 rounded-xl border border-border bg-card/60 p-3">
                  <span className="grid h-8 w-8 place-items-center rounded-full bg-profile-avatar text-[10px] font-semibold text-white">
                    SC
                  </span>
                  <div>
                    <p className="text-[12.5px] font-medium text-foreground">
                      Sarah Chen
                    </p>
                    <p className="text-[10.5px] text-muted-foreground">
                      Staff Engineer
                    </p>
                  </div>
                </div>
              </div>
              <p className="mt-5 text-[11.5px] leading-5 text-muted-foreground">
                Exec will inspect the repository and create one concise plan.
                Implementation waits for Sarah’s approval.
              </p>
              <div className="mt-6 flex justify-end gap-2">
                <Button
                  label="Back"
                  variant="secondary"
                  size="sm"
                  onClick={() => setStep("approach")}
                />
                <Button
                  label="Create task"
                  variant="primary"
                  size="sm"
                  onClick={() =>
                    onNavigate(
                      state.tasks[0]
                        ? `cadence-task:${state.tasks[0].id}`
                        : "kanban",
                    )
                  }
                />
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

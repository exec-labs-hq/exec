import { useEffect, useState } from "react";
import type { Repository } from "../workspace-model.js";
import { Button } from "@astryxdesign/core/Button";
import { ExecBrandHeader } from "../ExecBrandHeader.js";
import { ExecPromptBox } from "../ExecPromptBox.js";
import { useCadence } from "./CadenceProvider.js";
import { PageHeader } from "./cadence-ui.js";

export function CadenceNewWork({
  repositories,
  onNavigate,
  onCreateRepository,
}: {
  repositories: Repository[];
  onNavigate: (target: string) => void;
  onCreateRepository: () => void;
}): React.JSX.Element {
  const { state } = useCadence();
  const [text, setText] = useState(
    "Add resumable uploads and preserve progress after app restart.",
  );
  const [repositoryId, setRepositoryId] = useState<string | null>(null);
  const [step, setStep] = useState<"prompt" | "approach" | "cadence">("prompt");
  const [repositoryRequiredNotice, setRepositoryRequiredNotice] = useState(0);

  // Repository selection is deliberate. Do not silently assign the first hydrated repository.
  useEffect(() => {
    if (repositoryId && !repositories.some((repository) => repository.id === repositoryId)) {
      setRepositoryId(null);
    }
  }, [repositories, repositoryId]);

  useEffect(() => {
    if (repositoryRequiredNotice === 0) return;
    const timeout = window.setTimeout(() => setRepositoryRequiredNotice(0), 4_000);
    return () => window.clearTimeout(timeout);
  }, [repositoryRequiredNotice]);

  const repositoryName =
    repositories.find((repository) => repository.id === repositoryId)?.name ?? null;

  return (
    <div className="flex h-full min-h-0 flex-col">
      {step !== "prompt" && (
        <PageHeader
          title="New work"
          subtitle={step === "approach" ? "Choose how to work" : "Create cadence task"}
        />
      )}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className={'mx-auto flex min-h-full w-full max-w-[720px] flex-col justify-center px-6 py-10 sm:px-10 ' + (step === "prompt" ? "pb-24" : "")}>
          {step === "prompt" ? (
            <>
              <ExecBrandHeader
                className="mb-6"
                onOpenProfile={() => onNavigate("profile")}
              />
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
                onSubmitBlocked={() => setRepositoryRequiredNotice((notice) => notice + 1)}
                repositoryOptions={repositories.map((repository) => ({
                  id: repository.id,
                  name: repository.name,
                }))}
                selectedRepositoryId={repositoryId}
                onRepositoryChange={setRepositoryId}
                onCreateRepository={onCreateRepository}
                onSubmit={() => setStep("approach")}
              />
            </>
          ) : step === "approach" ? (
            <div className="space-y-2">
              <button
                onClick={() => onNavigate("live")}
                className="flex w-full items-center gap-4 rounded-card border border-border bg-card/50 p-4 text-left hover:border-border-strong hover:bg-muted"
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
                className="flex w-full items-center gap-4 rounded-card border border-border bg-card/50 p-4 text-left hover:border-border-strong hover:bg-muted"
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
                <div className="mt-2 flex items-center gap-3 rounded-card border border-border bg-card/60 p-3">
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
      {repositoryRequiredNotice > 0 && (
        <div
          className="pointer-events-none fixed inset-x-0 bottom-6 z-50 flex justify-center px-6"
          role="alert"
          aria-live="assertive"
        >
          <div className="rounded-sm border border-border-strong bg-card px-3 py-2 type-button text-foreground shadow-panel">
            Select a repository to continue.
          </div>
        </div>
      )}
    </div>
  );
}

import { Button } from "@astryxdesign/core/Button";
import type { Repository } from "../workspace-model.js";
import type { CadenceTask } from "./cadence-model.js";
import { PageHeader } from "./cadence-ui.js";

interface CanvasNode {
  id: string;
  label: string;
  kind: "screen" | "state" | "note";
  x: number;
  y: number;
  w: number;
  h: number;
}

const NODES: CanvasNode[] = [
  { id: "idle", label: "Upload · Idle", kind: "screen", x: 40, y: 60, w: 168, h: 108 },
  { id: "progress", label: "Upload · In progress", kind: "screen", x: 268, y: 40, w: 168, h: 108 },
  { id: "interrupted", label: "Restart · Ready to resume", kind: "state", x: 268, y: 200, w: 168, h: 96 },
  { id: "resuming", label: "Resuming", kind: "state", x: 500, y: 96, w: 156, h: 92 },
  { id: "done", label: "Complete", kind: "screen", x: 716, y: 60, w: 156, h: 100 },
  { id: "note", label: "Checkpoint saved after each confirmed chunk", kind: "note", x: 40, y: 210, w: 196, h: 86 },
];

const EDGES: Array<[string, string]> = [
  ["idle", "progress"],
  ["progress", "interrupted"],
  ["interrupted", "resuming"],
  ["resuming", "done"],
];

function center(node: CanvasNode): { x: number; y: number } {
  return { x: node.x + node.w / 2, y: node.y + node.h / 2 };
}

export function CanvasPreviewPage({
  task,
  repository,
  onNavigate,
}: {
  task: CadenceTask;
  repository: Repository | undefined;
  onNavigate: (target: string) => void;
}): React.JSX.Element {
  const byId = new Map(NODES.map((node) => [node.id, node]));
  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader
        title={`Design canvas · ${task.title}`}
        subtitle={`${repository?.name ?? "Repository"} · sample flow · 5 frames`}
      >
        <Button
          label="Artifacts"
          variant="ghost"
          size="sm"
          onClick={() => onNavigate("artifacts")}
        />
        <Button
          label="Open plan"
          variant="secondary"
          size="sm"
          onClick={() => onNavigate(`cadence-plan:${task.id}`)}
        />
      </PageHeader>
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_212px] max-[900px]:grid-cols-1">
        <div className="relative min-h-0 overflow-auto bg-[radial-gradient(circle_at_1px_1px,var(--color-border)_1px,transparent_0)] [background-size:22px_22px]">
          <div className="relative m-6 h-[520px] min-w-[920px] rounded-2xl border border-border bg-background/40">
            <svg
              className="pointer-events-none absolute inset-0 h-full w-full"
              aria-hidden="true"
            >
              {EDGES.map(([from, to]) => {
                const a = byId.get(from);
                const b = byId.get(to);
                if (!a || !b) return null;
                const start = center(a);
                const end = center(b);
                return (
                  <line
                    key={`${from}-${to}`}
                    x1={start.x}
                    y1={start.y}
                    x2={end.x}
                    y2={end.y}
                    stroke="var(--color-border-strong)"
                    strokeWidth={1.5}
                    strokeDasharray="4 4"
                  />
                );
              })}
            </svg>
            {NODES.map((node) => (
              <div
                key={node.id}
                className={`absolute rounded-card border p-2.5 text-[11px] shadow-inset-hairline ${
                  node.kind === "note"
                    ? "border-primary/40 bg-primary/10 text-foreground"
                    : node.kind === "state"
                      ? "border-border-strong bg-card text-foreground"
                      : "border-border-strong bg-card text-foreground"
                }`}
                style={{
                  left: node.x,
                  top: node.y,
                  width: node.w,
                  height: node.h,
                }}
              >
                <div className="flex items-center gap-1.5">
                  <span
                    className={
                      node.kind === "note"
                        ? "text-primary"
                        : node.kind === "state"
                          ? "text-warning"
                          : "text-muted-foreground"
                    }
                  >
                    {node.kind === "note" ? "✎" : node.kind === "state" ? "◇" : "▦"}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-medium">
                    {node.label}
                  </span>
                </div>
                {node.kind !== "note" && (
                  <div className="mt-2 space-y-1.5">
                    <div className="h-1.5 w-3/4 rounded bg-border" />
                    <div className="h-1.5 w-full rounded bg-border" />
                    <div className="h-1.5 w-2/3 rounded bg-border" />
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
        <aside className="min-h-0 overflow-y-auto border-l border-border bg-sidebar/45 px-3 py-4 max-[900px]:hidden">
          <p className="mb-2 text-[10px] font-medium uppercase tracking-[0.09em] text-muted-foreground">
            Frames
          </p>
          <div className="space-y-0.5">
            {NODES.map((node) => (
              <div
                key={node.id}
                className="flex items-center gap-2 rounded-sm px-2 py-1.5 text-[11.5px] text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <span className="text-muted-foreground">
                  {node.kind === "note" ? "✎" : node.kind === "state" ? "◇" : "▦"}
                </span>
                <span className="min-w-0 flex-1 truncate">{node.label}</span>
              </div>
            ))}
          </div>
          <p className="mt-5 text-[10.5px] leading-4 text-muted-foreground">
            Mocked design canvas. A live Figma-style surface is planned for a
            future Team-plan iteration.
          </p>
        </aside>
      </div>
    </div>
  );
}

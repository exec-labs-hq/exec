import { createContext, useContext, useState, type ReactNode } from "react";
import type {
  StudioFileOperationStart,
  StudioFileOperationStatus,
} from "../model/file-operation.js";
import type { ScopeAction } from "../model/export-targets.js";
import { useCanvasFileOperation } from "./useCanvasFileOperation.js";
export interface ExportScopeValue {
  projectId: string;
  status: StudioFileOperationStatus | null;
  /** The file action the shared owner last started. */
  action: ScopeAction | null;
  start: (
    action: ScopeAction,
    effect: () => Promise<StudioFileOperationStart>,
  ) => Promise<void>;
}
const Scope = createContext<ExportScopeValue | null>(null);
/**
 * The single finite file-operation owner for PNG export and image replacement
 * (contracts 11.7: one token and one dialog per chrome lifetime). Every surface that starts
 * a native file action reads this scope, so two controls can never race two dialogs.
 */
export function ExportScope({
  projectId,
  children,
}: {
  projectId: string;
  children: ReactNode;
}) {
  const operation = useCanvasFileOperation(projectId);
  const [action, setAction] = useState<ScopeAction | null>(null);
  // The owner admits one action at a time: `effect` only runs once admitted, so a
  // refused (busy) start never relabels the action that is really pending.
  const start: ExportScopeValue["start"] = (next, effect) => {
    if (operation.status?.state !== "pending") setAction(null);
    return operation.start(() => {
      setAction(next);
      return effect();
    });
  };
  return (
    <Scope.Provider
      value={{ projectId, status: operation.status, action, start }}
    >
      {children}
    </Scope.Provider>
  );
}
/** Reuse the chrome-level scope when present; otherwise own one for this subtree. */
export function ExportScopeBoundary({
  projectId,
  children,
}: {
  projectId: string;
  children: ReactNode;
}) {
  const inherited = useContext(Scope);
  if (inherited) return <>{children}</>;
  return <ExportScope projectId={projectId}>{children}</ExportScope>;
}
export function useExportScope(): ExportScopeValue | null {
  return useContext(Scope);
}

import { createContext, useContext, useMemo, useReducer } from "react";
import type { CadenceAction, CadenceState } from "./cadence-model.js";
import {
  createCadenceFixtures,
  createEmptyCadenceState,
} from "./cadence-fixtures.js";
import { cadenceReducer } from "./cadence-reducer.js";

interface CadenceContextValue {
  state: CadenceState;
  dispatch: React.Dispatch<CadenceAction>;
}
const CadenceContext = createContext<CadenceContextValue | null>(null);

export function CadenceProvider({
  fixtureRepositoryIds,
  children,
}: {
  fixtureRepositoryIds: string[] | null;
  children: React.ReactNode;
}): React.JSX.Element {
  const [state, dispatch] = useReducer(
    cadenceReducer,
    fixtureRepositoryIds
      ? createCadenceFixtures(fixtureRepositoryIds)
      : createEmptyCadenceState(),
  );
  const value = useMemo(() => ({ state, dispatch }), [state]);
  return (
    <CadenceContext.Provider value={value}>{children}</CadenceContext.Provider>
  );
}
export function useCadence(): CadenceContextValue {
  const value = useContext(CadenceContext);
  if (!value) throw new Error("useCadence must be used inside CadenceProvider");
  return value;
}

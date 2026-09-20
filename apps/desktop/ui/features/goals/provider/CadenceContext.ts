import { createContext, useContext } from "react";
import type { CadenceContextValue } from "../model/runtime.js";

export const CadenceContext = createContext<CadenceContextValue | null>(null);

export function useCadence(): CadenceContextValue {
  const value = useContext(CadenceContext);
  if (!value) throw new Error("useCadence must be used inside CadenceProvider");
  return value;
}

import type { ReactNode } from "react";
/** The title of one inspector section, in sentence case like the rest of the panel. */
export function SectionTitle({ children }: { children: ReactNode }) {
  return <h3 className="type-caption font-medium text-foreground">{children}</h3>;
}

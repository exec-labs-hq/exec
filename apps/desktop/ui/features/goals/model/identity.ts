/** The title a plan carries until a person names it. */
export const UNTITLED_PLAN_TITLE = "Untitled plan";

/** Derive a human plan title from the first non-empty outcome line. */
export function deriveTitle(prompt: string): string {
  const line = prompt
    .split("\n")
    .map((part) => part.trim())
    .find((part) => part.length > 0);
  return (line ?? UNTITLED_PLAN_TITLE).slice(0, 200);
}

/** A URL/path-safe slug matching the server's accepted plan-slug grammar. */
export function slugify(input: string): string {
  const base = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return base || "plan";
}

/** Normalize a Git remote into its stable portable identity without credentials. */
export function normalizeRemote(remoteUrl: string | null | undefined): {
  canonicalRemote: string;
  origin: "remote" | "local";
} {
  const raw = (remoteUrl ?? "").trim();
  if (!raw) return { canonicalRemote: "", origin: "local" };

  let host = "";
  let path = "";
  const ssh = raw.match(/^[^@]+@([^:]+):(.+)$/);
  if (ssh && ssh[1] && ssh[2]) {
    host = ssh[1].toLowerCase();
    path = ssh[2];
  } else {
    try {
      const url = new URL(raw);
      host = url.host.toLowerCase();
      path = url.pathname.replace(/^\/+/, "");
    } catch {
      return { canonicalRemote: raw.replace(/\.git$/, ""), origin: "remote" };
    }
  }
  path = path.replace(/\.git$/, "").replace(/\/+$/, "");
  return { canonicalRemote: `${host}/${path}`, origin: "remote" };
}

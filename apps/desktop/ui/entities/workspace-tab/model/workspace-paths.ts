export function isWorkspaceEntryPath(path: string | null, entryPath: string): path is string {
  return path !== null && (path === entryPath || path.startsWith(`${entryPath}/`));
}

export function rebasedWorkspacePath(path: string, fromPath: string, toPath: string): string {
  return path === fromPath ? toPath : `${toPath}${path.slice(fromPath.length)}`;
}

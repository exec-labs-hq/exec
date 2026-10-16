/** A name is missing when it is blank or still the placeholder ("Untitled", "Untitled artifact", "untitled 2"). */
export function needsArtifactName(title: string): boolean {
  const name = title.trim();
  return name === '' || /^untitled\b/i.test(name);
}

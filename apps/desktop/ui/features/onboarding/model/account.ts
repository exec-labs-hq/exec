/** The signed-in person, as much of them as onboarding shows. Built from the Clerk user at the gate. */
export interface OnboardingAccount {
  id: string;
  firstName: string | null;
  /** Used as the avatar's accessible name. */
  displayName: string;
  email: string | null;
  imageUrl: string | null;
}

/** "Welcome to Exec, Maya", or the plain title when there is no first name to use. */
export function welcomeTitle(base: string, firstName: string | null): string {
  const name = firstName?.trim();
  return name ? `${base}, ${name}` : base;
}

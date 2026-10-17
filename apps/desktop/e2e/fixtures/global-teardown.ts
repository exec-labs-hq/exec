import { resolveStudioHostDir } from './global-setup.js';
import { removeOwnedStaging } from './staging-ownership.js';

export default async function globalTeardown(): Promise<void> {
  const token = process.env.EXEC_E2E_STUDIO_RUN_TOKEN;
  // Only this run's exact marker grants cleanup; an environment path alone grants nothing.
  if (token) await removeOwnedStaging(resolveStudioHostDir(), token);
}

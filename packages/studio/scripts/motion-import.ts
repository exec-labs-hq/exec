import { importHyperframesProject, inspectMotionGuide } from '../packages/host/src/ops/motion-import.js';

const usage = [
  'Usage',
  '  npm --prefix packages/studio run motion:import -- hyperframes <source-folder> <exec-worktree> [title]',
  '  npm --prefix packages/studio run motion:import -- guide <motion.md-folder>',
].join('\n');

try {
  const [kind, sourceDirectory, workspace, title, ...extra] = process.argv.slice(2);
  if (kind === 'hyperframes' && sourceDirectory && workspace && extra.length === 0) {
    const result = await importHyperframesProject({ sourceDirectory, workspace, title });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else if (kind === 'guide' && sourceDirectory && workspace === undefined) {
    process.stdout.write(`${JSON.stringify(await inspectMotionGuide(sourceDirectory), null, 2)}\n`);
  } else if (kind === '--help' || kind === '-h') {
    process.stdout.write(`${usage}\n`);
  } else {
    throw new Error(usage);
  }
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}

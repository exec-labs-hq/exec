import assert from 'node:assert/strict';
import { cpus, totalmem } from 'node:os';
import { performance } from 'node:perf_hooks';
import { fixture } from '../packages/project/tests/fixture.ts';
import { writeProject } from '../packages/project/src/write.ts';

const processors = cpus();
const hardware = {
  platform: process.platform,
  architecture: process.arch,
  cpu: processors[0]?.model ?? 'unknown',
  logicalCpus: processors.length,
  memoryGiB: Number((totalmem() / 1024 ** 3).toFixed(2)),
  node: process.version,
};
const project = await fixture(2_000);
try {
  // Exactly one first durable write. Validation, canonicalization and fsync remain timed.
  const cpuStart = process.cpuUsage();
  const start = performance.now();
  const saved = await writeProject(project.dir, project.project);
  const elapsed = performance.now() - start;
  const cpu = process.cpuUsage(cpuStart);
  console.info(JSON.stringify({
    benchmark: 'studio-first-durable-save',
    nodes: 2_000,
    samples: 1,
    hardware,
    wallMs: elapsed,
    cpuMs: { user: cpu.user / 1_000, system: cpu.system / 1_000 },
    limitMs: 150,
    changedPaths: saved.changedPaths,
  }));
  assert.equal(saved.changedPaths.length, 3, 'The first save must durably write all three project files');
  assert.ok(elapsed < 150, `The first durable save exceeded 150 ms: ${elapsed.toFixed(1)} ms`);
} finally {
  await project.cleanup();
}

import { parentPort, workerData } from "node:worker_threads";
import variant from "@jitl/quickjs-singlefile-cjs-release-sync";
import { newQuickJSWASMModuleFromVariant } from "quickjs-emscripten-core";

async function render(): Promise<string> {
  const interpreter = await newQuickJSWASMModuleFromVariant(variant);
  // Reserve the guest budget before jobs run so Emscripten refreshes its views.
  // QuickJS 0.32.0 loses job-result views if memory grows during a Promise job:
  // https://github.com/justjake/quickjs-emscripten/issues/240
  // Its FFI typings omit the implementation's allocator module; check it at runtime.
  const ffi = interpreter.getFFI();
  if (!("module" in ffi)) throw new Error("Canvas render could not complete");
  const heap = ffi.module;
  if (
    !heap ||
    typeof heap !== "object" ||
    !("_malloc" in heap) ||
    typeof heap._malloc !== "function" ||
    !("_free" in heap) ||
    typeof heap._free !== "function"
  )
    throw new Error("Canvas render could not complete");
  const reservation: unknown = heap._malloc(256 * 1024 * 1024);
  if (
    typeof reservation !== "number" ||
    !Number.isSafeInteger(reservation) ||
    reservation <= 0
  )
    throw new Error("Canvas render could not complete");
  heap._free(reservation);
  const runtime = interpreter.newRuntime();
  runtime.setMemoryLimit(256 * 1024 * 1024);
  runtime.setMaxStackSize(512 * 1024);
  const deadline = Date.now() + 5000;
  let interrupts = 0;
  runtime.setInterruptHandler(
    () => ++interrupts > 50000 || Date.now() >= deadline,
  );
  const context = runtime.newContext();
  try {
    // All functions, including JSX's Function constructor, belong to QuickJS.
    // Only serialized text crosses this boundary; no host callbacks are exposed.
    for (const source of [
      workerData.bundle,
      `StudioRealm.run(${JSON.stringify(workerData.input)})`,
    ]) {
      const evaluation = context.evalCode(source);
      const failed = !!evaluation.error;
      evaluation.dispose();
      if (failed) return "";
    }
    let jobs = 0;
    while (runtime.hasPendingJob()) {
      if (++jobs > 10000 || Date.now() >= deadline) return "";
      const execution = runtime.executePendingJobs(1);
      const failed = !!execution.error;
      execution.dispose();
      if (failed) return "";
    }
    const output = context.evalCode(
      'typeof __result === "string" && __result.length <= 67108864 ? __result : ""',
    );
    try {
      return output.error ? "" : context.getString(output.value);
    } finally {
      output.dispose();
    }
  } finally {
    context.dispose();
    runtime.dispose();
  }
}

void render().then(
  (output) => parentPort!.postMessage(output),
  () => parentPort!.postMessage(""),
);

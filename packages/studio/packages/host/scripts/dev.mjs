// Build preparation owns compilation and assets. Runtime readiness only loads
// the prepared bundle, matching the packaged host startup path.
await import(new URL("../../../dist/host.mjs", import.meta.url));

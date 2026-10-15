// Use the production loaders/assets for development too: raw Kiwi/Markdown imports
// are part of the copied engine and cannot be executed by plain tsx.
await import("./bundle.mjs");
await import(new URL("../../../dist/host.mjs", import.meta.url));

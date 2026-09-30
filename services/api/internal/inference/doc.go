// Package inference is Exec's provider-neutral model gateway.
//
// Callers speak one vocabulary - ChatRequest, DecisionRequest, Model - and never
// a vendor SDK. Capabilities are small interfaces (Chatter, Decider, Catalog),
// not one interface per model: a model is data, addressed by a reference of the
// form "<provider>:<model>", so adding a model is configuration and adding a
// provider is one adapter package plus explicit wiring in cmd/api.
//
// Dependency direction is strict: provider adapters import this package, and
// this package never imports an adapter or an SDK.
//
// The Gateway is the single entry point for every caller, whether an HTTP
// handler serving the desktop or another domain inside this process. It
// resolves aliases, enforces the model allowlist, routes to the provider, and
// records usage in the inference ledger.
package inference

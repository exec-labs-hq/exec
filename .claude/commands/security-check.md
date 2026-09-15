---
description: Perform Security by Construction audit across all modified code
---

Audit your changes against the 7-stage Security by Construction pipeline:

1. **Input:** Is all external input (chat text, IPC messages, CLI args, deep links) treated as untrusted?
2. **Validation:** Are inputs validated at the boundary with schemas (Zod, Serde) before logic runs? Are paths checked for traversal (`..`)?
3. **Authorization:** Are operations authorized via verified cryptographic session claims (Clerk session JWT)?
4. **Logic:** Are race conditions prevented with critical sections and transaction locks?
5. **Data Access:** Are all SQL queries parameterized? Are secrets excluded from SQLite and profile tables?
6. **Subprocesses:** Is shell execution prohibited (`sh -c` is forbidden)? Are processes spawned with discrete argument arrays?
7. **Output:** Are error logs sanitized? Are internal terms (`sidecar`, `bridge`, `IPC rejected`) absent from UI copy?

Ensure `git diff` contains no secrets or backend keys in `VITE_*` variables.

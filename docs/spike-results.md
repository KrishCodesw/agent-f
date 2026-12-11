# S0 spike results

Verifies that the SDK calls in the spec are real. One short session, spike only — no product code.
Work is in `spikes/` (its own package.json). `docs/spec/` was not edited.

## Method

Each spec call was attempted against a real service. A row is "verified" only when the call was
actually made and the signature/event name observed. Anything that could not be run (missing key,
missing CLI, network) is marked "not verified" and is listed as a spec deviation in STATE.md.

## Results

| # | Call (spec section) | Verified signature / event name | Differs from spec (yes/no) |
|---|---------------------|---------------------------------|----------------------------|
| 1 | Claude Agent SDK `query()` streaming input mode; `interrupt()`; `resume` with session id (10.2) | not verified — ANTHROPIC_API_KEY is empty, skipped per task | no — skipped, not verified |

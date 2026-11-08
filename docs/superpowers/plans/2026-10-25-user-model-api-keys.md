# User Model API Keys Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let each local Power install configure its own OpenAI/Anthropic API keys and select key mode per Claude/Codex character without replacing existing CLI login.

**Architecture:** A local credential module stores Anthropic's key in a private file and asks the official Codex CLI to store OpenAI's key in an isolated `CODEX_HOME`; it exposes status, save, test, and delete to localhost-only settings routes. Main chat and control harness choose credentials per character at child-process spawn, defaulting to existing CLI login. The settings UI never receives key text after save.

**Tech Stack:** Node.js 22.19, existing Claude Code/Codex CLIs, vanilla HTML/JS, `node:test`; no new dependency.

**Spec:** `docs/superpowers/specs/2026-10-25-user-model-api-keys-design.md`

## Global Constraints

- Preserve existing login and personas by default; no secret in argv, logs, transcript, project, or HTTP response.
- Only local single-user Power installations; remote phone settings cannot edit credentials.
- OpenAI/Anthropic model calls only; existing subscription image path unchanged.
- Source changes in isolated current-state copy; backup affected live files before installation.

## Review Focus

- OpenAI key install failure must not mark configured or alter the normal Codex login.
- Malformed or empty key input must not be saved; old key remains on replacement failure.
- Changing role mode while a turn runs must not switch that turn's credentials.
- Existing ambient API-key environment must not silently enter the wrong mode.
- Credential text must never appear in settings/meta/error HTTP responses or child argv.

---

### Task 1: Local credential storage and CLI isolation

**Files:** Create `model-keys.mjs`, `model-keys.test.mjs`.

**Interfaces:** `createModelKeys({home,findBin,spawn})` → `{status,save,remove,test,environment}`; `environment(engine,mode)` supplies only the selected child's auth overrides. `save('openai',key)` feeds official Codex `login --with-api-key` over stdin under a dedicated `CODEX_HOME`; `save('anthropic',key)` atomically writes a private file. `status()` returns booleans only.

- [ ] Write failing tests for isolation, redaction, failed replace, removal, and mode environment.
- [ ] Run `node --test model-keys.test.mjs`; confirm failures.
- [ ] Implement module without new dependencies.
- [ ] Re-run tests; confirm pass.

### Task 2: Power settings and role routing

**Files:** Modify `app.mjs`, `control-panel.mjs` if needed; add or extend app tests.

**Interfaces:** localhost-only `/api/model-keys` GET/POST for status/save/test/remove; `settings.modelAuth` map character ID → `login|api`. Route ordinary chat and control sessions through selected child environment; missing key fails before CLI launch; capture mode at turn start.

- [ ] Write failing route and spawn tests for per-character switching and no fallback.
- [ ] Run targeted tests; confirm failures.
- [ ] Implement minimal settings and routing changes.
- [ ] Run targeted tests; confirm pass.

### Task 3: Settings UI and integrated verification

**Files:** Modify `ui.html`; add UI test only for credentials/forms behavior if browser harness already covers it; update `docs/capabilities.md`.

**Interfaces:** Settings shows provider keys with masked input, test/remove, and per-role mode selector; displays status only, clears input after save, and keeps existing login default.

- [ ] Add UI assertions for no secret echo and role switch.
- [ ] Implement UI and run UI/route tests.
- [ ] Run `node --test --test-concurrency=2` in isolated copy, lint/syntax checks, and a local temp-home smoke test with stub CLIs.
- [ ] Compare affected original files to baseline, back them up, install only tested changes, then rerun targeted live-source tests and check Power health.

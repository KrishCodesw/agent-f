# Changelog

All notable changes to this project are recorded here. The format follows
Keep a Changelog, and the project uses semantic versioning.

## [Unreleased]

## [0.1.0] - 2026-12-24

Pre-release for install and upgrade validation before 1.0.0.

### Added

- `@krishthecodesw/agent-hub` CLI with one-command local start, stop, status,
  logs, credentials, password reset, upgrade, reset, and doctor commands.
- Local Docker Compose profile with password-only loopback auth, a generated
  admin password, UI-managed OpenCode/Claude agents, LiveKit, voice gateway,
  and local STT/TTS containers.
- Hub writes connector config and token files for agents created in the UI;
  the runner polls its config directory and starts or stops agents.
- `/v1/auth/mode` reports local versus TOTP login for the web login page.
- Security policy, contributing guide, DCO sign-off, CLA, and third-party
  notices.

### Changed

- Connector image now installs `opencode-ai` when requested and each compose
  service starts its own entrypoint.
- Container images include the project license and OCI license metadata.

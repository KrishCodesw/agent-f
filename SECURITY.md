# Security policy

## Supported versions

| Version | Supported |
| --- | --- |
| 1.0.x | Yes |
| 0.1.x | Pre-release; fixes are published as new pre-release versions |

## Report a vulnerability

Do not open a public issue for a security problem.

Use GitHub private vulnerability reporting:
https://github.com/KrishCodesw/agent-f/security/advisories/new

Include the affected version, steps to reproduce, and the impact. Do not include
real secrets, tokens, passwords, or private data in the report. Redact them.

We aim to acknowledge a report within 3 business days. We aim to publish a fix
and an advisory after we confirm the problem and prepare a release.

## Scope

In scope: the hub, connector, web dashboard, CLI package, container images,
and deployment files in this repository.

Out of scope: third-party services and images that the project does not build
(Docker Desktop, PostgreSQL, LiveKit, Prometheus, Grafana, Alertmanager, and
the base images from Docker Hub).

## Local mode warning

`AUTH_MODE=local` is a loopback-only, password-only mode for one person on one
machine. It refuses to start when `HUB_HOST` is not a loopback host. Do not
expose a local stack to a network. Production deployments must use the default
TOTP mode.

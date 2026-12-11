## 16 Failure handling

| Failure | Detection | System behavior | Recovery |
| --- | --- | --- | --- |
| Hub process stops | Docker health check | Connectors connect again with back-off and send their outbox. Dashboards connect again with `lastSeq`. Pending approvals expire (section 11.4). | Docker restarts the hub. Normal recovery time is 30 seconds. |
| PostgreSQL stops | `/readyz` fails. Alert `DatabaseWriteErrors`. | The hub does not acknowledge events. Producers keep events in their outbox. REST calls return 503. | Start PostgreSQL. Producers send again. |
| Runner stops | Docker health check. Missed heartbeats. | Lane A agents go offline. A running task becomes `failed` with the code `agent_lost` after 120 seconds. Workspaces stay on the volume. | Docker restarts the runner. The operator starts the tasks again. |
| Network between a connector and the hub breaks | 3 missed heartbeats | The agent goes offline in the dashboard. The connector keeps events in its outbox. An approval request waits at most 10 minutes. After that, the adapter denies the action. | The connector connects again and sends the outbox. |
| LiveKit stops | The call to `/v1/voice/token` fails. | Voice is not available. Text functions work. | Restart `livekit`. |
| `stt` or `tts` stops | `voice_unavailable` error | The dashboard shows the text of the agent reply. | Restart the service. |
| Disk is full | PostgreSQL errors. Alert `DatabaseWriteErrors`. | Same as when PostgreSQL stops. | Delete old backups. Run the retention job. Make the disk larger. |
| Credential leak | Report by a person, or an unknown host in the audit log | The credential works until it is revoked. | Section 18.6. A revoke closes the socket in 5 seconds. |
| Two operators decide the same approval | HTTP status 409 | The first decision wins. | None needed. |
| Clock error on a producer | Difference between `ts` and `received_at` above 5 minutes | The hub uses `received_at` for retention and for latency measures. | Correct the clock with `chrony`. |
| A migration fails | The hub exits at start | Each migration runs in one transaction, so the database does not change. | Section 18.7, rollback. |


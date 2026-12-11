## 15 Observability

### 15.1 Logs

Each service writes one JSON object for each log line to standard output. Docker keeps 5 files of 20 MB for each container (`max-size` and `max-file` in `/etc/docker/daemon.json`). Each line has these fields: `ts`, `level`, `msg`, `requestId`, `agentId`, `operatorId`, and `eventType`. Fields that do not apply are not present.

### 15.2 Metrics

| Metric | Type | Labels | Meaning |
| --- | --- | --- | --- |
| `agenthub_events_total` | counter | `type`, `lane` | Events stored. |
| `agenthub_dropped_events_total` | counter | `reason` | Events not stored. The reasons are `duplicate`, `schema`, and `gap`. |
| `agenthub_event_fanout_seconds` | histogram | none | Time from the database commit to the socket write on the dashboard. |
| `agenthub_db_write_seconds` | histogram | none | Time of one event batch write. |
| `agenthub_db_write_errors_total` | counter | none | Failed batch writes. |
| `agenthub_agents` | gauge | `state` | Agents in each state. |
| `agenthub_ws_connections` | gauge | `kind` | Open sockets. The kinds are `dashboard`, `connector`, and `mcp`. |
| `agenthub_approvals_pending` | gauge | none | Pending approvals. |
| `agenthub_command_ack_seconds` | histogram | `type` | Time from a command to its result. |
| `agenthub_agent_disconnects_total` | counter | `lane` | Lost agent connections. |
| `agenthub_voice_turn_seconds` | histogram | none | Time from the end of an utterance to the start of the spoken acknowledgement. |

### 15.3 Health endpoints

The endpoint `/healthz` returns 200 when the process runs. The endpoint `/readyz` returns 200 when a query `SELECT 1` to the database succeeds in 1 second. Docker uses `/readyz` as the container health check.

### 15.4 Alerts

Prometheus evaluates the rules in `deploy/alerts.yml`. Alertmanager sends each alert to the hub endpoint `/internal/alerts`. The hub writes an audit row with the action `alert.firing` or `alert.resolved`. The hub shows firing alerts in a banner on the dashboard. The hub cannot send a banner when it is down. For that case, the administrator creates an external uptime monitor for `https://HUB_HOST/readyz` (Chapter 18).

### 15.5 Dashboard panels

The administrator creates one Grafana dashboard with these panels:

| Panel | Query |
| --- | --- |
| Agents by state | `sum by (state) (agenthub_agents)` |
| Events per second | `sum(rate(agenthub_events_total[1m]))` |
| Event delivery p95 | `histogram_quantile(0.95, sum by (le) (rate(agenthub_event_fanout_seconds_bucket[5m])))` |
| Command result p95 | `histogram_quantile(0.95, sum by (le, type) (rate(agenthub_command_ack_seconds_bucket[5m])))` |
| Database write p95 | `histogram_quantile(0.95, sum by (le) (rate(agenthub_db_write_seconds_bucket[5m])))` |
| Open sockets | `sum by (kind) (agenthub_ws_connections)` |
| Voice acknowledgement p95 | `histogram_quantile(0.95, sum by (le) (rate(agenthub_voice_turn_seconds_bucket[15m])))` |


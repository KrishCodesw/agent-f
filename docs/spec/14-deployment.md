## 14 Deployment

### 14.1 Host

| Item | Value |
| --- | --- |
| Operating system | Ubuntu Server 24.04 LTS |
| Size | 4 vCPU, 16 GB RAM, 200 GB SSD (Chapter 4) |
| Software | Docker Engine 27 or later with the Compose plugin |
| Public addresses | One IPv4 address and one DNS name for `HUB_HOST` |
| Firewall | Allow TCP 80, 443, and 7881. Allow UDP 443 and UDP 50000 to 50200. Deny all other inbound traffic. |
| Time | `chrony` runs. The clock error is below 1 second. |

### 14.2 Installation parameters

The administrator writes these values in `.env` in the repository root. Set the mode to 600.

| Variable | Value | Used by |
| --- | --- | --- |
| `HUB_HOST` | The public DNS name of the installation | caddy, hub |
| `POSTGRES_USER`, `POSTGRES_DB` | `agenthub` | postgres, hub, backup |
| `POSTGRES_PASSWORD` | 32 random bytes in base64url | postgres, hub, backup |
| `SESSION_SECRET` | 32 random bytes in base64 | hub |
| `TOTP_ENC_KEY` | 32 random bytes in base64 | hub |
| `INTERNAL_TOKEN` | 32 random bytes in base64url | hub, voice-gateway, alertmanager |
| `LIVEKIT_API_KEY` | A random string of 16 characters | hub, voice-gateway, livekit |
| `LIVEKIT_API_SECRET` | 32 random bytes in base64url | hub, voice-gateway, livekit |
| `ANTHROPIC_API_KEY` | The API key of the organization | runner only |
| `GRAFANA_ADMIN_PASSWORD` | 24 random characters | grafana |

Make a random value with `openssl rand -base64 32`.

### 14.3 Repository layout

```
agent-hub/
  package.json
  pnpm-workspace.yaml
  pnpm-lock.yaml
  compose.yaml
  .env
  agents.d/                 one YAML file for each Lane A agent
  docker/node.Dockerfile
  docker/caddy.Dockerfile
  deploy/Caddyfile
  deploy/livekit.yaml
  deploy/prometheus.yml
  deploy/alerts.yml
  deploy/alertmanager.yml
  deploy/alertmanager.token
  deploy/grafana-datasource.yml
  services/stt/Dockerfile
  services/stt/main.py
  services/tts/Dockerfile
  services/tts/main.py
  packages/shared/          schemas, adapters, sequencer
  packages/hub/
  packages/web/
  packages/connector/
  packages/voice-gateway/
```

### 14.4 Backup and restore

The `backup` service in the Compose file writes one `pg_dump` file in custom format every 24 hours to the volume `backups`. It deletes files older than 14 days. The recovery point objective is 24 hours (NFR-04). Chapter 18 gives the restore procedure. The administrator copies the volume `backups` to storage outside the host every day. A snapshot of the host disk by the hosting provider also satisfies this rule.

### 14.5 Compose file

The file is `compose.yaml`. Only `caddy` and `livekit` publish ports. The network `data` holds only `postgres`, `hub`, and `backup`. The `runner` is on the network `app` and cannot reach the database.

```yaml
name: agenthub

networks:
  data: {}
  app: {}

volumes:
  pgdata: {}
  backups: {}
  caddy_data: {}
  caddy_config: {}
  workspaces: {}
  runner_state: {}
  stt_models: {}
  prom_data: {}
  grafana_data: {}

services:
  postgres:
    image: postgres:16
    restart: unless-stopped
    environment:
      POSTGRES_USER: ${POSTGRES_USER}
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD}
      POSTGRES_DB: ${POSTGRES_DB}
    volumes:
      - pgdata:/var/lib/postgresql/data
    networks: [data]
    healthcheck:
      test: ['CMD-SHELL', 'pg_isready -U ${POSTGRES_USER} -d ${POSTGRES_DB}']
      interval: 10s
      timeout: 5s
      retries: 6

  hub:
    build:
      context: .
      dockerfile: docker/node.Dockerfile
      args:
        PACKAGE: hub
    restart: unless-stopped
    environment:
      NODE_ENV: production
      PORT: 8080
      METRICS_PORT: 9100
      HUB_HOST: ${HUB_HOST}
      DATABASE_URL: postgres://${POSTGRES_USER}:${POSTGRES_PASSWORD}@postgres:5432/${POSTGRES_DB}
      SESSION_SECRET: ${SESSION_SECRET}
      TOTP_ENC_KEY: ${TOTP_ENC_KEY}
      INTERNAL_TOKEN: ${INTERNAL_TOKEN}
      LIVEKIT_API_KEY: ${LIVEKIT_API_KEY}
      LIVEKIT_API_SECRET: ${LIVEKIT_API_SECRET}
      VOICE_GATEWAY_URL: http://voice-gateway:8090
    depends_on:
      postgres:
        condition: service_healthy
    networks: [data, app]
    healthcheck:
      test: ['CMD', 'node', '-e', "fetch('http://127.0.0.1:8080/readyz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]
      interval: 15s
      timeout: 5s
      retries: 4

  runner:
    build:
      context: .
      dockerfile: docker/node.Dockerfile
      args:
        PACKAGE: connector
        EXTRA_NPM: opencode-ai
    restart: unless-stopped
    read_only: true
    tmpfs: [/tmp]
    cap_drop: [ALL]
    security_opt: ['no-new-privileges:true']
    environment:
      ANTHROPIC_API_KEY: ${ANTHROPIC_API_KEY}
      HOME: /state
      AGENTS_DIR: /etc/agent-hub/agents.d
    volumes:
      - ./agents.d:/etc/agent-hub/agents.d:ro
      - workspaces:/srv/workspaces
      - runner_state:/state
    depends_on: [hub]
    networks: [app]

  caddy:
    build:
      context: .
      dockerfile: docker/caddy.Dockerfile
    restart: unless-stopped
    ports: ['80:80', '443:443', '443:443/udp']
    environment:
      HUB_HOST: ${HUB_HOST}
    volumes:
      - caddy_data:/data
      - caddy_config:/config
    depends_on: [hub, livekit]
    networks: [app]

  livekit:
    image: livekit/livekit-server:latest
    restart: unless-stopped
    command: --config /etc/livekit.yaml
    environment:
      LIVEKIT_KEYS: '${LIVEKIT_API_KEY}: ${LIVEKIT_API_SECRET}'
    volumes:
      - ./deploy/livekit.yaml:/etc/livekit.yaml:ro
    ports: ['7881:7881', '50000-50200:50000-50200/udp']
    networks: [app]

  voice-gateway:
    build:
      context: .
      dockerfile: docker/node.Dockerfile
      args:
        PACKAGE: voice-gateway
    restart: unless-stopped
    environment:
      NODE_ENV: production
      PORT: 8090
      METRICS_PORT: 9101
      HUB_URL: http://hub:8080
      LIVEKIT_URL: ws://livekit:7880
      LIVEKIT_API_KEY: ${LIVEKIT_API_KEY}
      LIVEKIT_API_SECRET: ${LIVEKIT_API_SECRET}
      INTERNAL_TOKEN: ${INTERNAL_TOKEN}
      STT_URL: http://stt:8001
      TTS_URL: http://tts:8002
    depends_on: [hub, livekit, stt, tts]
    networks: [app]

  stt:
    build: ./services/stt
    restart: unless-stopped
    volumes:
      - stt_models:/models
    networks: [app]

  tts:
    build: ./services/tts
    restart: unless-stopped
    networks: [app]

  backup:
    image: postgres:16
    restart: unless-stopped
    environment:
      PGPASSWORD: ${POSTGRES_PASSWORD}
    entrypoint: ['/bin/sh', '-c']
    command:
      - |
        while true; do
          pg_dump -h postgres -U ${POSTGRES_USER} -Fc ${POSTGRES_DB} > /backups/agenthub-$$(date -u +%Y%m%dT%H%M%SZ).dump
          find /backups -name 'agenthub-*.dump' -mtime +14 -delete
          sleep 86400
        done
    volumes:
      - backups:/backups
    depends_on:
      postgres:
        condition: service_healthy
    networks: [data]

  prometheus:
    image: prom/prometheus:latest
    restart: unless-stopped
    command:
      - --config.file=/etc/prometheus/prometheus.yml
      - --storage.tsdb.retention.time=30d
    volumes:
      - ./deploy/prometheus.yml:/etc/prometheus/prometheus.yml:ro
      - ./deploy/alerts.yml:/etc/prometheus/alerts.yml:ro
      - prom_data:/prometheus
    networks: [app]

  alertmanager:
    image: prom/alertmanager:latest
    restart: unless-stopped
    volumes:
      - ./deploy/alertmanager.yml:/etc/alertmanager/alertmanager.yml:ro
      - ./deploy/alertmanager.token:/etc/alertmanager/token:ro
    networks: [app]

  grafana:
    image: grafana/grafana:latest
    restart: unless-stopped
    environment:
      GF_SECURITY_ADMIN_PASSWORD: ${GRAFANA_ADMIN_PASSWORD}
      GF_SERVER_ROOT_URL: https://${HUB_HOST}/grafana/
      GF_SERVER_SERVE_FROM_SUB_PATH: 'true'
    volumes:
      - grafana_data:/var/lib/grafana
      - ./deploy/grafana-datasource.yml:/etc/grafana/provisioning/datasources/datasource.yml:ro
    networks: [app]
```

The hub runs pending migrations at start. It takes a PostgreSQL advisory lock first, so two starts cannot run the same migration.

### 14.6 Dockerfiles and service source

File `docker/node.Dockerfile` builds the hub, the runner, the connector, and the voice gateway. The build argument `PACKAGE` selects the package.

```dockerfile
FROM node:24-slim
RUN corepack enable
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile && pnpm -r build
ARG EXTRA_NPM=
RUN if [ -n "$EXTRA_NPM" ]; then npm install -g $EXTRA_NPM; fi
RUN mkdir -p /srv/workspaces /state /var/lib/agent-hub \
 && chown -R node:node /srv/workspaces /state /var/lib/agent-hub
ARG PACKAGE
ENV PACKAGE=${PACKAGE}
USER node
CMD ["sh", "-c", "cd /repo/packages/${PACKAGE} && node dist/main.js"]
```

File `docker/caddy.Dockerfile` builds the dashboard and puts it in the Caddy image.

```dockerfile
FROM node:24-slim AS web
RUN corepack enable
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile && pnpm --filter web build

FROM caddy:2
COPY --from=web /repo/packages/web/dist /srv/web
COPY deploy/Caddyfile /etc/caddy/Caddyfile
```

File `services/stt/Dockerfile`:

```dockerfile
FROM python:3.12-slim
WORKDIR /app
RUN pip install --no-cache-dir faster-whisper fastapi uvicorn python-multipart
COPY main.py .
ENV WHISPER_MODEL=small.en HF_HOME=/models
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8001"]
```

File `services/stt/main.py`:

```python
import io
import os

from fastapi import FastAPI, UploadFile
from faster_whisper import WhisperModel

app = FastAPI()
model = WhisperModel(
    os.environ.get('WHISPER_MODEL', 'small.en'),
    device='cpu',
    compute_type='int8',
)


@app.post('/v1/transcribe')
async def transcribe(file: UploadFile):
    data = await file.read()
    segments, _ = model.transcribe(io.BytesIO(data), language='en', vad_filter=True)
    return {'text': ' '.join(s.text.strip() for s in segments)}


@app.get('/healthz')
def healthz():
    return {'ok': True}
```

File `services/tts/Dockerfile`:

```dockerfile
FROM python:3.12-slim
WORKDIR /app
RUN pip install --no-cache-dir piper-tts fastapi uvicorn
ADD https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/lessac/medium/en_US-lessac-medium.onnx /models/
ADD https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/lessac/medium/en_US-lessac-medium.onnx.json /models/
COPY main.py .
ENV PIPER_MODEL=/models/en_US-lessac-medium.onnx
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8002"]
```

File `services/tts/main.py`:

```python
import os
import subprocess
import tempfile

from fastapi import FastAPI, Response
from pydantic import BaseModel

app = FastAPI()
MODEL = os.environ.get('PIPER_MODEL', '/models/en_US-lessac-medium.onnx')


class Request(BaseModel):
    text: str


@app.post('/v1/synthesize')
def synthesize(req: Request):
    with tempfile.NamedTemporaryFile(suffix='.wav') as out:
        subprocess.run(
            ['piper', '--model', MODEL, '--output_file', out.name],
            input=req.text.encode('utf-8'),
            check=True,
            timeout=30,
        )
        out.seek(0)
        return Response(content=out.read(), media_type='audio/wav')


@app.get('/healthz')
def healthz():
    return {'ok': True}
```

### 14.7 Configuration files

File `deploy/Caddyfile`. The `/internal` and `/metrics` paths are never sent to the hub.

```
{$HUB_HOST} {
	encode zstd gzip

	@blocked path /internal/* /metrics
	respond @blocked 404

	handle /livekit/* {
		uri strip_prefix /livekit
		reverse_proxy livekit:7880
	}

	handle /grafana/* {
		reverse_proxy grafana:3000
	}

	@api path /v1/* /mcp /healthz /readyz
	handle @api {
		reverse_proxy hub:8080
	}

	handle {
		header {
			Strict-Transport-Security max-age=31536000
			X-Content-Type-Options nosniff
			Referrer-Policy no-referrer
			Content-Security-Policy "default-src 'self'; connect-src 'self' wss://{$HUB_HOST}; media-src 'self' blob:; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'"
		}
		root * /srv/web
		try_files {path} /index.html
		file_server
	}
}
```

File `deploy/livekit.yaml`. The keys come from the variable `LIVEKIT_KEYS`.

```yaml
port: 7880
log_level: info
rtc:
  tcp_port: 7881
  port_range_start: 50000
  port_range_end: 50200
  use_external_ip: true
```

File `deploy/prometheus.yml`:

```yaml
global:
  scrape_interval: 15s
rule_files:
  - /etc/prometheus/alerts.yml
alerting:
  alertmanagers:
    - static_configs:
        - targets: ['alertmanager:9093']
scrape_configs:
  - job_name: hub
    static_configs:
      - targets: ['hub:9100']
  - job_name: voice-gateway
    static_configs:
      - targets: ['voice-gateway:9101']
```

File `deploy/alerts.yml`:

```yaml
groups:
  - name: agenthub
    rules:
      - alert: HubMetricsDown
        expr: up{job='hub'} == 0
        for: 2m
        labels:
          severity: critical
        annotations:
          summary: The hub metrics endpoint does not answer.
      - alert: DatabaseWriteErrors
        expr: increase(agenthub_db_write_errors_total[5m]) > 0
        labels:
          severity: critical
        annotations:
          summary: The hub cannot write events to the database.
      - alert: EventFanoutSlow
        expr: histogram_quantile(0.95, sum by (le) (rate(agenthub_event_fanout_seconds_bucket[5m]))) > 0.5
        for: 10m
        labels:
          severity: warning
        annotations:
          summary: The 95th percentile of event delivery is above 500 ms.
      - alert: ApprovalsWaiting
        expr: agenthub_approvals_pending > 10
        for: 15m
        labels:
          severity: warning
        annotations:
          summary: More than 10 approvals wait for a decision.
      - alert: AgentsDisconnecting
        expr: increase(agenthub_agent_disconnects_total[15m]) > 5
        labels:
          severity: warning
        annotations:
          summary: Agents disconnect more than 5 times in 15 minutes.
      - alert: EventsDropped
        expr: increase(agenthub_dropped_events_total{reason!='duplicate'}[10m]) > 0
        labels:
          severity: warning
        annotations:
          summary: The hub dropped events that were not duplicates.
      - alert: VoiceSlow
        expr: histogram_quantile(0.95, sum by (le) (rate(agenthub_voice_turn_seconds_bucket[15m]))) > 2.5
        for: 10m
        labels:
          severity: warning
        annotations:
          summary: The 95th percentile of the voice acknowledgement is above 2.5 seconds.
```

File `deploy/alertmanager.yml`:

```yaml
route:
  receiver: hub
  group_by: [alertname]
  group_wait: 10s
  group_interval: 1m
  repeat_interval: 1h
receivers:
  - name: hub
    webhook_configs:
      - url: http://hub:8080/internal/alerts
        send_resolved: true
        http_config:
          authorization:
            type: Bearer
            credentials_file: /etc/alertmanager/token
```

File `deploy/grafana-datasource.yml`:

```yaml
apiVersion: 1
datasources:
  - name: Prometheus
    type: prometheus
    access: proxy
    url: http://prometheus:9090
    isDefault: true
```

### 14.8 Ports

| Port | Protocol | Service | Public |
| --- | --- | --- | --- |
| 80, 443 | TCP | caddy | Yes |
| 443 | UDP | caddy (HTTP/3) | Yes |
| 7881 | TCP | livekit (ICE over TCP) | Yes |
| 50000 to 50200 | UDP | livekit (media) | Yes |
| 7880 | TCP | livekit signaling, through Caddy at `/livekit` | No |
| 8080 | TCP | hub API | No |
| 9100 | TCP | hub metrics | No |
| 8090, 9101 | TCP | voice-gateway API and metrics | No |
| 8001, 8002 | TCP | stt, tts | No |
| 5432 | TCP | postgres | No |
| 9090, 9093, 3000 | TCP | prometheus, alertmanager, grafana (Grafana through Caddy at `/grafana`) | No |


FROM python:3.12-slim
ARG VERSION="dev"
LABEL org.opencontainers.image.title="agent-hub-stt" \
      org.opencontainers.image.source="https://github.com/KrishCodesw/agent-f" \
      org.opencontainers.image.licenses="LicenseRef-MITNC-1.0" \
      org.opencontainers.image.version=$VERSION
WORKDIR /app
RUN apt-get update && apt-get upgrade -y && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir faster-whisper fastapi uvicorn python-multipart
COPY services/stt/main.py .
COPY services/stt/warmup.wav .
COPY LICENSE /app/LICENSE
COPY THIRD_PARTY_NOTICES.md /app/THIRD_PARTY_NOTICES.md
ENV WHISPER_MODEL=small.en HF_HOME=/models
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8001"]

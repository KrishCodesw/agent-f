FROM python:3.12-slim
ARG VERSION="dev"
LABEL org.opencontainers.image.title="agent-hub-tts" \
      org.opencontainers.image.source="https://github.com/KrishCodesw/agent-f" \
      org.opencontainers.image.licenses="LicenseRef-MITNC-1.0" \
      org.opencontainers.image.version=$VERSION
WORKDIR /app
RUN apt-get update && apt-get upgrade -y && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir piper-tts fastapi uvicorn
ADD https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/lessac/medium/en_US-lessac-medium.onnx /models/
ADD https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/lessac/medium/en_US-lessac-medium.onnx.json /models/
COPY services/tts/main.py .
COPY LICENSE /app/LICENSE
COPY THIRD_PARTY_NOTICES.md /app/THIRD_PARTY_NOTICES.md
ENV PIPER_MODEL=/models/en_US-lessac-medium.onnx
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8002"]

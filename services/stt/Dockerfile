FROM python:3.12-slim
WORKDIR /app
RUN pip install --no-cache-dir faster-whisper fastapi uvicorn python-multipart
COPY main.py .
ENV WHISPER_MODEL=small.en HF_HOME=/models
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8001"]

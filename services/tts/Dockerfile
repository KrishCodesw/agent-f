FROM python:3.12-slim
WORKDIR /app
RUN pip install --no-cache-dir piper-tts fastapi uvicorn
ADD https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/lessac/medium/en_US-lessac-medium.onnx /models/
ADD https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/lessac/medium/en_US-lessac-medium.onnx.json /models/
COPY main.py .
ENV PIPER_MODEL=/models/en_US-lessac-medium.onnx
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8002"]

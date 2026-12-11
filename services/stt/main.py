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

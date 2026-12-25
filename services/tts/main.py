import io
import os
import threading
import wave

from fastapi import FastAPI, Response
from piper import PiperVoice
from pydantic import BaseModel

app = FastAPI()
MODEL = os.environ.get('PIPER_MODEL', '/models/en_US-lessac-medium.onnx')
voice = PiperVoice.load(MODEL)
_lock = threading.Lock()


def synthesize(text: str) -> bytes:
    buffer = io.BytesIO()
    with _lock:
        with wave.open(buffer, 'wb') as wav:
            voice.synthesize_wav(text, wav)
    return buffer.getvalue()


# Run one synthesis at startup so the first voice reply is not delayed by
# lazy model initialization inside the voice gateway's 5 second timeout.
synthesize('Ready.')


class Request(BaseModel):
    text: str


@app.post('/v1/synthesize')
def synth(req: Request):
    return Response(content=synthesize(req.text), media_type='audio/wav')


@app.get('/healthz')
def healthz():
    return {'ok': True}

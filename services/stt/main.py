import io
import os
import wave

import numpy as np
from fastapi import FastAPI, UploadFile
from faster_whisper import WhisperModel

SAMPLE_RATE = 16000


def decode_wav(data: bytes) -> np.ndarray | None:
    # Decode PCM WAV directly instead of through PyAV, whose open() signature
    # changed in newer releases used by the image.
    with wave.open(io.BytesIO(data), 'rb') as wav:
        channels = wav.getnchannels()
        rate = wav.getframerate()
        width = wav.getsampwidth()
        frames = wav.readframes(wav.getnframes())
    if width != 2:
        return None
    pcm = np.frombuffer(frames, dtype=np.int16).astype(np.float32) / 32768.0
    if channels > 1:
        pcm = pcm.reshape(-1, channels).mean(axis=1)
    if rate != SAMPLE_RATE and pcm.size > 0:
        target_len = max(1, round(pcm.size * SAMPLE_RATE / rate))
        pcm = np.interp(
            np.linspace(0, pcm.size - 1, target_len), np.arange(pcm.size), pcm
        ).astype(np.float32)
    return pcm


app = FastAPI()
model = WhisperModel(
    os.environ.get('WHISPER_MODEL', 'small.en'),
    device='cpu',
    compute_type='int8',
)


def _warmup() -> None:
    # Run one real utterance through VAD and decoding so the first caller does
    # not pay model warm-up time inside the voice gateway's 5 second timeout.
    path = os.path.join(os.path.dirname(__file__), 'warmup.wav')
    with open(path, 'rb') as f:
        pcm = decode_wav(f.read())
    if pcm is not None:
        list(
            model.transcribe(pcm, language='en', beam_size=1, vad_filter=True)[0]
        )


_warmup()


@app.post('/v1/transcribe')
async def transcribe(file: UploadFile):
    pcm = decode_wav(await file.read())
    if pcm is None or pcm.size == 0:
        return {'text': ''}
    segments, _ = model.transcribe(
        pcm, language='en', beam_size=1, vad_filter=True
    )
    return {'text': ' '.join(s.text.strip() for s in segments)}

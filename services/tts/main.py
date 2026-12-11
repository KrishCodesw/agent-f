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

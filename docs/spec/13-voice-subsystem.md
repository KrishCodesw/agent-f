## 13 Voice subsystem

### 13.1 Parts

| Part | Role |
| --- | --- |
| Browser | Captures the microphone and plays audio with the LiveKit client SDK. |
| `livekit` | Relays audio between the browser and the gateway. |
| `voice-gateway` | Joins the room as a participant. It cuts speech into utterances, calls `stt` and `tts`, and talks to the hub. |
| `stt` | `POST /v1/transcribe` takes a WAV file and returns `{text}`. It uses faster-whisper with the model `small.en` on CPU. |
| `tts` | `POST /v1/synthesize` takes `{text}` and returns a WAV file. It uses Piper with the voice `en_US-lessac-medium`. |

The gateway talks to the hub on two internal interfaces. Both need the header `Authorization: Bearer INTERNAL_TOKEN`. Caddy does not route them.

| Interface | Purpose |
| --- | --- |
| `POST /internal/voice/messages` with `{agentId, operatorId, text}` | The hub stores the message with `via` set to `voice`. If the agent is `idle`, the hub starts a task with the text. If the agent is `working`, the hub sends a `send_message` command. |
| WebSocket `/internal/voice/events?agentId=ID` | The hub sends each `message.final` event from the agent and each `approval.requested` event. |

### 13.2 Call flow

Figure 8 shows the flow.

1. The operator selects Call on an agent card. The dashboard sends `POST /v1/voice/token` with the agent identifier.
2. The hub inserts a `voice_sessions` row with the room name `voice-` and a new UUID. It makes a LiveKit access token for the operator. The token is valid for 10 minutes. It allows join, publish audio, and subscribe.
3. The hub sends `POST /rooms` to the gateway with the room name, the agent identifier, and the operator identifier. The gateway joins the room.
4. The browser joins the room through `wss://HUB_HOST/livekit` and publishes the microphone track.
5. The gateway decodes the audio to 16 kHz mono PCM. It measures the energy of each 20 ms frame. An utterance starts when the energy is above -45 dBFS. It ends after 700 ms of energy below that level.
6. The gateway ignores utterances shorter than 300 ms. It cuts utterances longer than 30 seconds.
7. The gateway sends the utterance to `stt`. It sends the text to the hub with `POST /internal/voice/messages`.
8. The gateway asks `tts` to speak the words `Sent to` and the agent name. It plays the audio in the room.
9. When the hub sends a `message.final` event of the agent, the gateway speaks its first 400 characters. If the text is longer, the gateway adds the words `The full text is on the screen.`
10. When the hub sends `approval.requested`, the gateway speaks `Approval needed for` and the tool name. The operator must decide in the dashboard.
11. The call ends when the operator leaves the room or after 5 minutes without speech. The hub sets `voice_sessions.ended_at`.

### 13.3 Rules

1. Voice cannot approve or deny an action.
2. When the operator speaks while audio plays, the gateway stops the audio in 200 ms and clears its queue.
3. The hub allows one active call for each operator and one for each agent.
4. The latency in NFR-06 covers the system part only. It runs from the end of the utterance to the start of the spoken acknowledgement. The time that the agent needs to think is not in the measure.
5. The system part has this budget: end detection 700 ms, speech to text 900 ms, hub 100 ms, first audio from `tts` 500 ms. The total is 2,200 ms.
6. If `stt` or `tts` does not answer in 5 seconds, the gateway sends the event `error` with the code `voice_unavailable` to the hub. The dashboard shows the text of the agent reply instead.


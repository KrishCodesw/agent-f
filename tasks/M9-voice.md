# M9 Voice

Read: scripts/spec 13 ; 14.5 (livekit, voice-gateway, stt, tts) ; 14.6 (stt, tts) ; 14.7 (livekit.yaml) ; 12.1

Known spec gap (record in STATE.md): /internal/voice/messages and /internal/voice/events (13.1) are not in the 9.x tables.
Implement them exactly as chapter 13 says, with bearer INTERNAL_TOKEN. Caddy never routes /internal.

Build: packages/voice-gateway (livekit-server-sdk, @livekit/rtc-node): rooms API, end-of-speech detection (-45 dBFS, 700 ms, minimum 300 ms, maximum 30 s),
stt and tts clients, barge-in within 200 ms, the spoken acknowledgement, speaking message.final (400 characters), the approval notice (voice never approves).
Hub: POST /v1/voice/token, voice_sessions rows, one call per operator and per agent, the internal endpoints. Dashboard: the call bar.
Metric agenthub_voice_turn_seconds.

Acceptance: 50 test utterances (generate wav files with the tts service) through the real stack: p95 acknowledgement <= 2.5 s;
stt or tts down gives voice_unavailable and a text fallback; a call ends after 5 minutes of silence. scripts/verify PASS.

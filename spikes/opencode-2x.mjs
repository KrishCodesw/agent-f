/**
 * OpenCode 2.x spike: verify SDK calls against spec 10.3.
 * Runs two modes:
 *  (a) in-process via @opencode/sdk (OpenCode.create)
 *  (b) network client via @opencode/client OpenCode.make({baseUrl}) against `opencode serve`
 *
 * Auth for (b): Basic auth username "opencode", password OPENCODE_PASSWORD.
 */
import { OpenCode as InProcHost } from '@opencode/sdk';
import { OpenCode as NetClient } from '@opencode/client';

const BASE = 'http://127.0.0.1:41000';
const PASS = 'spike-pass';
const auth = 'Basic ' + Buffer.from(`opencode:${PASS}`).toString('base64');

const results = [];

function note(mode, call, ok, detail) {
  results.push({ mode, call, ok, detail: detail || '' });
  console.log(`${ok ? 'OK ' : 'FAIL'} ${mode}/${call} ${detail || ''}`);
}

async function tryCall(label, fn, ms = 20000) {
  let timer;
  const p = Promise.race([
    fn(),
    new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('timeout')), ms); }),
  ]);
  try {
    const v = await p;
    return { ok: true, value: v };
  } catch (e) {
    clearTimeout(timer);
    return { ok: false, error: e.message };
  }
}

async function networkClientTest() {
  console.log('=== network client (@opencode/client) ===');
  const oc = NetClient.make({ baseUrl: BASE, headers: { Authorization: auth } });

  const r1 = await tryCall('server.info', () => oc.server.info());
  if (r1.ok) note('network', 'server.info', true, JSON.stringify(r1.value).slice(0, 160));
  else note('network', 'server.info', false, r1.error);

  const r2 = await tryCall('session.create', () => oc.session.create({ location: { directory: '.' } }));
  let sid = null;
  if (r2.ok) {
    sid = r2.value.id || r2.value.data?.id;
    note('network', 'session.create', true, `id=${sid}`);
  } else {
    note('network', 'session.create', false, r2.error);
    const r2b = await tryCall('session.create(noloc)', () => oc.session.create({}));
    if (r2b.ok) { sid = r2b.value.id || r2b.value.data?.id; note('network', 'session.create(noloc)', true, `id=${sid}`); }
    else note('network', 'session.create(noloc)', false, r2b.error);
  }

  if (sid) {
    const r3 = await tryCall('session.prompt', () => oc.session.prompt({ sessionID: sid, text: 'reply with exactly the word ok' }));
    note('network', 'session.prompt', r3.ok, r3.ok ? 'sent' : r3.error);

    let evtypes = [];
    try {
      const iter = oc.event.subscribe({ types: ['session.idle', 'session.execution.started'] });
      const p = (async () => {
        for await (const ev of iter) { evtypes.push(ev.type); if (evtypes.length >= 3) return; }
      })();
      await Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 15000))]);
      note('network', 'event.subscribe', true, `types=[${evtypes.join(',')}]`);
    } catch (e) { note('network', 'event.subscribe', false, e.message); }

    const r5 = await tryCall('session.interrupt', () => oc.session.interrupt({ sessionID: sid, resume: false }));
    note('network', 'session.interrupt', r5.ok, r5.ok ? 'ok' : r5.error);

    try {
      await oc.permission.reply({ sessionID: sid, requestID: 'does-not-exist', decision: 'reject' });
      note('network', 'permission.reply', true, 'accepted request');
    } catch (e) { note('network', 'permission.reply', false, e.message); }
  }

  console.log('network client done');
}

async function inProcessTest() {
  console.log('=== in-process (@opencode/sdk) ===');
  const host = await InProcHost.create();
  const r1 = await tryCall('sessions.create', () => host.sessions.create({ location: { directory: '.' } }));
  let sid = null;
  if (r1.ok) { sid = r1.value.id; note('in-process', 'sessions.create', true, `id=${sid}`); }
  else note('in-process', 'sessions.create', false, r1.error);

  if (sid) {
    const r2 = await tryCall('sessions.prompt', () => host.sessions.prompt({ sessionID: sid, text: 'reply with exactly the word ok' }));
    note('in-process', 'sessions.prompt', r2.ok, r2.ok ? 'sent' : r2.error);

    let evtypes = [];
    try {
      const iter = host.events.subscribe();
      const p = (async () => {
        for await (const event of iter) { evtypes.push(event.type); if (evtypes.length >= 3) return; }
      })();
      await Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 15000))]);
      note('in-process', 'events.subscribe', true, `types=[${evtypes.join(',')}]`);
    } catch (e) { note('in-process', 'events.subscribe', false, e.message); }

    const r4 = await tryCall('sessions.interrupt', () => host.sessions.interrupt({ sessionID: sid }));
    note('in-process', 'sessions.interrupt', r4.ok, r4.ok ? 'ok' : r4.error);
  }

  await host.close();
  console.log('in-process done');
}

async function main() {
  await networkClientTest();
  console.log('---');
  await inProcessTest();
  console.log('=== SUMMARY ===');
  for (const r of results) console.log(`${r.ok ? 'OK ' : 'FAIL'} ${r.mode}/${r.call} ${r.detail}`);
}

main().catch((e) => {
  console.error('SPIKE ERROR:', e.message);
  process.exit(1);
});

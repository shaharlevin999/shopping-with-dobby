// Tells a person that a new fridge note is waiting, without its content. Called right after a note is written (signed-in member) and every two minutes by the database (secret key).
// The deployed copy has the four helpers from ../push/logic.js written into the file itself.
import postgres from 'npm:postgres@3.4.5';
import { encrypt, okEndpoint, vapid } from '../push/logic.js';
const sql = postgres(Deno.env.get('SUPABASE_DB_URL')!, { max: 1, prepare: false, idle_timeout: 10 });
const SITE = 'https://shaharlevin999.github.io', CORS = { 'access-control-allow-origin': SITE, 'access-control-allow-headers': 'authorization, apikey, content-type, x-client-info', 'content-type': 'application/json' };
const say = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: CORS });

async function member(req: Request) {
  const token = (req.headers.get('authorization') || '').replace(/^Bearer /, ''); if (!token) return false;
  const u = await fetch(Deno.env.get('SUPABASE_URL') + '/auth/v1/user', { headers: { authorization: 'Bearer ' + token, apikey: Deno.env.get('SUPABASE_ANON_KEY')! } });
  const uid = u.ok ? (await u.json()).id : null; if (!uid) return false;
  return (await sql`select 1 from public.members where uid = ${uid}`).length > 0;
}
async function run() {
  // Quiet from midnight to 8:00. The note is on the screen anyway, and the alert comes in the morning.
  const hour = +new Date().toLocaleString('en-GB', { timeZone: 'Asia/Jerusalem', hour: '2-digit', hour12: false }) % 24;
  if (hour < 8) return { quiet: true };
  const notes = await sql`select id, data->>'from' as from_name, data->>'to' as to_name from public.docs d where collection = 'config' and id like 'note-%' and data->>'done' is null and not exists (select 1 from private.push_sent s where s.key = 'note:' || d.id)`;
  if (!notes.length) return { notes: 0 };
  const subs = await sql`select id, data from public.docs where collection = 'config' and id like 'sub-%'`, [v] = await sql`select v from private.push_conf where k = 'vapid'`, res: number[] = [];
  for (const n of notes) {
    const to = subs.filter(s => s.data.who === n.to_name && okEndpoint(s.data.sub?.endpoint)); if (!to.length || !v) continue;
    const mine = await sql`insert into private.push_sent (key) values (${'note:' + n.id}) on conflict do nothing returning key`; if (!mine.length) continue; // claimed once, so it is never sent twice
    const msg = JSON.stringify({ title: `יש לך הודעה חדשה מ${String(n.from_name).slice(0, 20)}`, body: '', tag: n.id }); // the text itself is read only inside the app
    for (const s of to) try {
      const r = await fetch(s.data.sub.endpoint, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(10000), headers: { TTL: '86400', Urgency: 'high', 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', authorization: await vapid(s.data.sub.endpoint, v.v.jwk, v.v.pub, SITE) }, body: await encrypt(msg, s.data.sub) });
      if (r.status === 404 || r.status === 410) await sql`delete from public.docs where collection = 'config' and id = ${s.id}`;
      if (r.status >= 300) console.log('push refused', r.status); res.push(r.status); await r.body?.cancel();
    } catch (e) { console.log('push failed', String(e).slice(0, 200)); res.push(0); }
  }
  return { notes: notes.length, sent: res };
}
Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return say({ error: 'post only' }, 405);
  try {
    const key = req.headers.get('x-key'), ok = key ? (await sql`select 1 from private.push_conf where k = 'cron' and v #>> '{}' = ${key}`).length > 0 : await member(req);
    return ok ? say(await run()) : say({ error: 'not allowed' }, 401);
  } catch (e) { console.log(String(e).slice(0, 400)); return say({ error: 'failed' }, 500); }
});

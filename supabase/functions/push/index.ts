// Sends the family's notifications. Called every two minutes by the database (secret key), or by a signed-in member for a test.
import postgres from 'npm:postgres@3.4.5';
import { b64u, barOf, encrypt, listNews, okEndpoint, outNews, promoNews, staples, unb, vapid } from './logic.js';
const sql = postgres(Deno.env.get('SUPABASE_DB_URL')!, { max: 1, prepare: false, idle_timeout: 10 });
const SITE = 'https://shaharlevin999.github.io', CORS = { 'access-control-allow-origin': SITE, 'access-control-allow-headers': 'authorization, apikey, content-type, x-client-info', 'content-type': 'application/json' };
const say = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: CORS });

async function keys() {
  let [r] = await sql`select v from private.push_conf where k = 'vapid'`;
  if (!r) {
    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair;
    const v = { jwk: await crypto.subtle.exportKey('jwk', kp.privateKey), pub: b64u(await crypto.subtle.exportKey('raw', kp.publicKey)) };
    await sql`insert into private.push_conf (k, v) values ('vapid', ${sql.json(v as never)}) on conflict (k) do nothing`;
    [r] = await sql`select v from private.push_conf where k = 'vapid'`;
  }
  await sql`insert into public.docs (collection, id, data, updated_at) values ('config', 'push', ${sql.json({ pub: r.v.pub })}, now()) on conflict (collection, id) do update set data = excluded.data where public.docs.data is distinct from excluded.data`;
  return r.v;
}
type Sub = { id: string; data: { who: string; sub: { endpoint: string; keys: { p256dh: string; auth: string } } } };
async function send(s: Sub, msg: object, k: { jwk: JsonWebKey; pub: string }) {
  if (!okEndpoint(s.data?.sub?.endpoint)) return 0;
  try {
    const r = await fetch(s.data.sub.endpoint, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(10000), headers: { TTL: '43200', Urgency: 'normal', 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', authorization: await vapid(s.data.sub.endpoint, k.jwk, k.pub, SITE) }, body: await encrypt(JSON.stringify(msg), s.data.sub) });
    if (r.status === 404 || r.status === 410) await sql`delete from public.docs where collection = 'config' and id = ${s.id}`;
    if (r.status >= 300) console.log('push refused', r.status, (await r.text()).slice(0, 200));
    return r.status;
  } catch (e) { console.log('push failed', String(e).slice(0, 200)); return 0; }
}
const getSubs = () => sql<Sub[]>`select id, data from public.docs where collection = 'config' and id like 'sub-%'`;

async function test(req: Request) {
  const token = (req.headers.get('authorization') || '').replace(/^Bearer /, '');
  const u = await fetch(Deno.env.get('SUPABASE_URL') + '/auth/v1/user', { headers: { authorization: 'Bearer ' + token, apikey: Deno.env.get('SUPABASE_ANON_KEY')! } });
  const uid = u.ok ? (await u.json()).id : null; if (!uid) return say({ error: 'sign in' }, 401);
  const [m] = await sql`select name from public.members where uid = ${uid}`; if (!m) return say({ error: 'members only' }, 403);
  const { endpoint } = await req.json().catch(() => ({})), s = (await getSubs()).find(x => x.data.who === m.name && x.data.sub?.endpoint === endpoint);
  if (!s) return say({ error: 'not subscribed' }, 404);
  const status = await send(s, { title: 'ההתראות פועלות', body: `${m.name}, מעכשיו דובי יכול לעדכן אותך כאן.`, tag: 'test' }, await keys());
  return say({ ok: status >= 200 && status < 300, status });
}
async function tick() {
  const k = await keys(), subs = await getSubs(); if (!subs.length) return { subs: 0 };
  const docs = await sql`select collection, id, data from public.docs where collection in ('items', 'orders') or (collection = 'config' and id like 'prefs-%')`;
  const sent = new Set<string>((await sql`select key from private.push_sent`).map(r => r.key)), now = Date.now(), today = new Date().toLocaleDateString('sv', { timeZone: 'Asia/Jerusalem' }), hour = +new Date().toLocaleString('en-GB', { timeZone: 'Asia/Jerusalem', hour: '2-digit', hour12: false }) % 24;
  const items = docs.filter(d => d.collection === 'items').map(d => ({ id: d.id, ...d.data })), orders = docs.filter(d => d.collection === 'orders').map(d => d.data), pref = (w: string, p: string, d: boolean) => docs.find(x => x.id === 'prefs-' + w)?.data?.[p] ?? d;
  const jobs: [string, object][] = [], mark: string[] = [], who = [...new Set(subs.map(s => s.data.who))];
  const add = (p: string, d: boolean, m: { from?: string } | null) => { if (m) for (const w of who) if (w !== m.from && pref(w, p, d)) jobs.push([w, m]); };
  // Quiet from midnight to 8:00. What was added at night is told together in the first hour of the morning.
  if (hour >= 8) { const l = listNews(items, sent, now, hour === 8 ? 324e5 : 18e5); mark.push(...l.mark); l.out.forEach(m => add('list', true, m)); }
  if (hour >= 9 && hour < 21) {
    const o = outNews(orders, new Set(items.map(x => x.id)), sent, now); mark.push(...o.mark); add('out', false, o.out);
    const [f] = await sql`select updated_at::text as at from public.price_file where id = 1`, [st] = await sql`select v from private.push_conf where k = 'price'`;
    if (f && st?.v !== f.at) {
      const bars = new Map<string, string>(), put = (id: string, d: { name?: string }) => { const b = barOf(id, d); if (b) bars.set(b, d?.name || ''); };
      for (const id of staples(orders)) for (const x of orders) if (x.items?.[id]) put(id, x.items[id]);
      for (const x of items) put(x.id, x);
      if (bars.size) { const [g] = await sql`select gz from public.price_file where id = 1`; const p = promoNews(bars, JSON.parse(await new Response(new Blob([unb(g.gz)]).stream().pipeThrough(new DecompressionStream('gzip'))).text()), sent, today); mark.push(...p.mark); add('promo', true, p.out); }
      await sql`insert into private.push_conf (k, v) values ('price', ${sql.json(f.at)}) on conflict (k) do update set v = excluded.v`;
    }
  }
  if (mark.length) await sql`insert into private.push_sent ${sql(mark.map(key => ({ key })))} on conflict do nothing`; // marked first, so nothing is ever sent twice
  const res = await Promise.all(jobs.flatMap(([w, m]) => subs.filter(s => s.data.who === w).map(s => send(s, m, k))));
  return { subs: subs.length, marked: mark.length, sent: res };
}
Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return say({ error: 'post only' }, 405);
  try {
    const key = req.headers.get('x-key');
    if (!key) return await test(req);
    const [c] = await sql`select 1 from private.push_conf where k = 'cron' and v #>> '{}' = ${key}`;
    return c ? say(await tick()) : say({ error: 'bad key' }, 401);
  } catch (e) { console.log(String(e).slice(0, 400)); return say({ error: 'failed' }, 500); }
});

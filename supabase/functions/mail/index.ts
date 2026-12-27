// Post office between the page and the agent's mailbox. The page puts messages in a queue; a small script inside the owner's own Gmail collects them, sends them only to the agent's address, and brings back only the agent's answers.
import postgres from 'npm:postgres@3.4.5';
const sql = postgres(Deno.env.get('SUPABASE_DB_URL')!, { max: 1, prepare: false, idle_timeout: 10 });
const BASE = Deno.env.get('SUPABASE_URL')!, SITE = 'https://shaharlevin999.github.io', CORS = { 'access-control-allow-origin': SITE, 'access-control-allow-headers': 'authorization, apikey, content-type, x-client-info', 'content-type': 'application/json' };
const say = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: CORS });
const ORDER = /^GL-\d{8}-\d{4}$/, hash = async (s: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map(b => b.toString(16).padStart(2, '0')).join('');

async function member(req: Request) {
  const token = (req.headers.get('authorization') || '').replace(/^Bearer /, ''); if (!token) return '';
  const u = await fetch(BASE + '/auth/v1/user', { headers: { authorization: 'Bearer ' + token, apikey: Deno.env.get('SUPABASE_ANON_KEY')! } });
  const uid = u.ok ? (await u.json()).id : null; if (!uid) return '';
  return (await sql`select name from public.members where uid = ${uid}`)[0]?.name || '';
}
const status = (d: Record<string, unknown>) => sql`insert into public.docs (collection, id, data, updated_at) values ('config', 'mail', ${sql.json(d as never)}, now()) on conflict (collection, id) do update set data = public.docs.data || excluded.data, updated_at = now()`;
const script = (key: string, to: string) => `// דובי: מעביר הזמנות מאפליקציית הקניות לסוכן, ואת התשובות שלו בחזרה.
// שולח רק לכתובת TO, וקורא רק הודעות שהגיעו ממנה. לא משלם ולא נכנס לאתרים.
// הפעלה: בוחרים install למעלה ולוחצים Run. עצירה: בוחרים stop ולוחצים Run.
const TO = '${to}';
const URL_ = '${BASE}/functions/v1/mail';
const KEY = '${key}'; // סוד. לא לשתף את הקובץ הזה

function install() {
  stop();
  ScriptApp.newTrigger('sync').timeBased().everyMinutes(1).create();
  GmailApp.search('from:' + TO, 0, 1);
  if (!sync()) throw new Error('החיבור לאפליקציה לא הצליח. העתיקו את הסקריפט שוב מהאפליקציה.');
  console.log('הכול מחובר. אפשר לסגור את החלון.');
}
function stop() { ScriptApp.getProjectTriggers().forEach(t => ScriptApp.deleteTrigger(t)); }

function sync() {
  const lock = LockService.getScriptLock(); if (!lock.tryLock(1000)) return true;
  try {
    const props = PropertiesService.getScriptProperties(), get = (k, d) => JSON.parse(props.getProperty(k) || d);
    let seen = get('seen', '[]'), done = get('done', '[]'); const inbox = [];
    if (props.getProperty('open') === '1') GmailApp.search('from:' + TO + ' newer_than:2d', 0, 10).forEach(t => t.getMessages().forEach(m => {
      if (seen.includes(m.getId()) || !fromAgent(m)) return;
      inbox.push({ id: m.getId(), at: m.getDate().getTime(), text: m.getPlainBody().slice(0, 60000) });
    }));
    const r = call({ in: inbox.slice(-10), done }); if (!r) return false;
    seen = seen.concat(inbox.map(m => m.id)).slice(-150); done = [];
    props.setProperties({ seen: JSON.stringify(seen), done: '[]', open: r.open ? '1' : '0' });
    r.out.forEach(m => { try { send(m); done.push(m.id); props.setProperty('done', JSON.stringify(done)); } catch (e) { console.log('לא נשלח: ' + e); } });
    if (done.length && call({ in: [], done })) props.setProperty('done', '[]');
    return true;
  } catch (e) { console.log(String(e)); return false; } finally { lock.releaseLock(); }
}
function fromAgent(m) { const f = m.getFrom(), a = (f.match(/<([^<>]+)>\\s*$/) || [0, f])[1]; return a.trim().toLowerCase() === TO; }
function send(m) {
  const files = m.csv ? [Utilities.newBlob('\\ufeff' + m.csv, 'text/csv', m.o + '.csv')] : [];
  if (m.kind === 'ans') for (const t of GmailApp.search('"' + m.o + '" from:' + TO, 0, 3)) { const last = t.getMessages().filter(fromAgent).pop(); if (last) return last.reply(m.body, { attachments: files }); }
  GmailApp.sendEmail(TO, 'הזמנת סופר ' + m.o, m.body, { attachments: files });
}
function call(data) {
  const r = UrlFetchApp.fetch(URL_, { method: 'post', contentType: 'application/json', headers: { 'x-mail-key': KEY }, payload: JSON.stringify(data), muteHttpExceptions: true });
  if (r.getResponseCode() === 401) { console.log('המפתח הוחלף. הסקריפט הזה נעצר.'); stop(); return null; }
  return r.getResponseCode() === 200 ? JSON.parse(r.getContentText()) : null;
}
`;

// The script's side, once a minute.
async function sync(b: { in?: { id: string; at: number; text: string }[]; done?: string[] }) {
  const [run] = await sql`select data->>'o' as o, (data->>'step')::int as step from public.docs where collection = 'config' and id = 'dubi'`, o = run?.o || '';
  for (const m of (Array.isArray(b.in) ? b.in : []).slice(0, 10)) {
    if (!/^[\w-]{5,40}$/.test(String(m.id)) || typeof m.text !== 'string' || !o || !m.text.includes(o)) continue; // only answers about the open order
    await sql`insert into public.docs (collection, id, data, updated_at) values ('config', ${'min-' + m.id}, ${sql.json({ o, at: Number(m.at) || Date.now(), text: m.text.slice(0, 60000) })}, now()) on conflict do nothing`;
  }
  for (const id of (Array.isArray(b.done) ? b.done : []).slice(0, 20)) if (/^[0-9a-f-]{36}$/.test(String(id))) {
    const [m] = await sql`update private.mail_out set sent_at = now() where id = ${id} and sent_at is null returning o, kind`;
    if (m) await status({ out: { id, o: m.o, kind: m.kind, state: 'sent', at: Date.now() } });
  }
  // Handed out once and only once, so nothing is ever sent twice. The short wait leaves time for "undo" in the page.
  const out = await sql`update private.mail_out set taken_at = now() where id in (select id from private.mail_out where taken_at is null and not cancelled and created_at < now() - interval '10 seconds' and created_at > now() - interval '12 hours' order by created_at limit 5) returning id, o, kind, body, csv`;
  const [s] = await sql`select data->>'seen' as seen from public.docs where collection = 'config' and id = 'mail'`;
  if (!s?.seen || Date.now() - +s.seen > 4 * 60000) { await status({ seen: Date.now() }); await sql`delete from public.docs where collection = 'config' and id like 'min-%' and updated_at < now() - interval '14 days'`; await sql`delete from private.mail_out where created_at < now() - interval '60 days'`; }
  return { out, open: !!o && run.step < 4 };
}
async function page(b: Record<string, string>, who: string) {
  if (b.op === 'setup') {
    const key = [...crypto.getRandomValues(new Uint8Array(32))].map(x => x.toString(16).padStart(2, '0')).join('');
    const [c] = await sql`update private.mail_conf set key_hash = ${await hash(key)} where id = 1 returning to_addr`; await status({ seen: 0 });
    return say({ script: script(key, c.to_addr) });
  }
  if (b.op === 'off') { await sql`update private.mail_conf set key_hash = null`; await sql`update private.mail_out set cancelled = true where taken_at is null`; await status({ seen: 0 }); return say({ ok: true }); }
  if (b.op === 'cancel') { const r = await sql`update private.mail_out set cancelled = true where id = ${String(b.id)} and taken_at is null returning id`; return say({ ok: r.length > 0 }); }
  if (b.op === 'send') {
    if (!ORDER.test(b.o || '') || !['order', 'ans'].includes(b.kind) || typeof b.text !== 'string' || !b.text || b.text.length > 40000 || (b.csv || '').length > 400000) return say({ error: 'bad message' }, 400);
    await sql`update private.mail_out set cancelled = true where o = ${b.o} and kind = ${b.kind} and taken_at is null`;
    const [m] = await sql`insert into private.mail_out (o, kind, body, csv, by_name) values (${b.o}, ${b.kind}, ${b.text}, ${b.csv || null}, ${who}) returning id`;
    await status({ out: { id: m.id, o: b.o, kind: b.kind, state: 'wait', at: Date.now() } }); return say({ ok: true, id: m.id });
  }
  return say({ error: 'unknown' }, 400);
}
Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return say({ error: 'post only' }, 405);
  try {
    const key = req.headers.get('x-mail-key');
    if (key) return (await sql`select 1 from private.mail_conf where key_hash = ${await hash(key)}`).length ? say(await sync(await req.json())) : say({ error: 'not allowed' }, 401);
    const who = await member(req); return who ? await page(await req.json(), who) : say({ error: 'not allowed' }, 401);
  } catch (e) { console.log(String(e).slice(0, 400)); return say({ error: 'failed' }, 500); }
});

// Takes the public price file that GitHub prepares twice a day and stores it for the family app. Called hourly by the database with a secret key.
import postgres from 'npm:postgres@3.4.5';
const sql = postgres(Deno.env.get('SUPABASE_DB_URL')!, { max: 1, prepare: false, idle_timeout: 10 });
const RAW = 'https://raw.githubusercontent.com/shaharlevin999/shopping-with-dobby/prices/';
const say = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
const get = async (f: string) => { const r = await fetch(RAW + f, { signal: AbortSignal.timeout(30000) }); if (!r.ok) throw new Error(f + ' ' + r.status); return r; };
type Dates = Record<string, string>;
async function pull() {
  const meta = await (await get('meta.json')).json(), [st] = await sql`select v from private.push_conf where k = 'cloud'`;
  if (st?.v === meta.at) return { skipped: 'same file' };
  const done = () => sql`insert into private.push_conf (k, v) values ('cloud', ${sql.json(meta.at)}) on conflict (k) do update set v = excluded.v`;
  const [cur] = await sql`select data->'info'->'dates' as d from public.docs where collection = 'config' and id = 'prices'`, now: Dates = cur?.d || {}, dates: Dates = meta.dates || {};
  if (Object.keys(now).some(s => now[s] > (dates[s] || ''))) { await done(); return { skipped: 'the app already has newer prices' }; }
  const gz = new Uint8Array(await (await get('prices.json.gz')).arrayBuffer()); if (gz.length > 5e6) throw new Error('too big');
  const j = JSON.parse(await new Response(new Blob([gz]).stream().pipeThrough(new DecompressionStream('gzip'))).text());
  if (j.v !== 1 || !Array.isArray(j.items) || j.items.length < 20000 || JSON.stringify(j.dates) !== JSON.stringify(dates)) throw new Error('unexpected file');
  let b = ''; for (let i = 0; i < gz.length; i += 32768) b += String.fromCharCode(...gz.subarray(i, i + 32768));
  await sql`select private.store_prices(${btoa(b)}, ${sql.json({ date: j.date, dates, products: j.items.length, by: 'cloud' })})`;
  await done(); return { stored: j.items.length, dates };
}
Deno.serve(async req => {
  try {
    const [c] = await sql`select 1 from private.push_conf where k = 'cron' and v #>> '{}' = ${req.headers.get('x-key') || ''}`;
    return c ? say(await pull()) : say({ error: 'bad key' }, 401);
  } catch (e) { console.log(String(e).slice(0, 300)); return say({ error: String(e).slice(0, 120) }, 500); }
});

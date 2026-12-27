// Thin layer over Supabase with the small document API the page uses.
const store = (() => {
  const URL_ = 'https://mrvcfjyxzudaebwcxpvp.supabase.co', KEY = 'sb_publishable_lGp6ydKNRSHgI5Q8xjLs6g_cqzLJGBx'; // public by design; access is enforced by database rules
  const sb = supabase.createClient(URL_, KEY), subs = new Set();
  const fail = e => { throw { code: ['42501', 'PGRST301', 'PGRST303'].includes(e.code) ? 'not_granted' : 'unavailable', message: e.message }; };
  const run = async q => { const { data, error } = await q; if (error) fail(error); return data; };
  const snap = (id, data) => ({ id, exists: data !== undefined, data: () => data });
  // One live channel. After any change or reconnect, the touched collection is read again, so nothing is missed.
  let chan = null; const timers = {};
  const refresh = c => { clearTimeout(timers[c]); timers[c] = setTimeout(() => subs.forEach(s => (!c || s.c === c) && s.read()), 120); };
  const open = () => { if (chan) return; chan = sb.channel('docs').on('postgres_changes', { event: '*', schema: 'public', table: 'docs' }, p => refresh(p.new?.collection || p.old?.collection)).subscribe(s => { if (s === 'SUBSCRIBED') refresh(''); }); };
  addEventListener('online', () => refresh('')); document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(''); });
  setInterval(() => { if (!document.hidden) refresh(''); }, 60000);
  const watch = (c, read, next, err) => {
    let n = 0; const s = { c, read: async () => { const k = ++n; try { const v = await read(); if (k === n && subs.has(s)) next(v); } catch (e) { if (k === n && e.code === 'not_granted') err?.(e); else if (k === n) setTimeout(() => subs.has(s) && k === n && s.read(), 5000); } } };
    subs.add(s); open(); s.read(); return () => subs.delete(s);
  };
  const query = (c, sort, max) => {
    const get = async () => { let q = sb.from('docs').select('id,data').eq('collection', c); let l = (await run(q)).map(r => snap(r.id, r.data)); if (sort) l.sort((a, b) => ((a.data()[sort[0]] || 0) - (b.data()[sort[0]] || 0)) * (sort[1] === 'desc' ? -1 : 1)); if (max) l = l.slice(0, max); return { docs: l, metadata: { fromCache: false } }; };
    return { get, orderBy: (f, d) => query(c, [f, d], max), limit: n => query(c, sort, n), onSnapshot: (a, b) => watch(c, get, a, b) };
  };
  const doc = (c, id) => {
    const get = async () => { const r = await run(sb.from('docs').select('data').eq('collection', c).eq('id', id).maybeSingle()); return snap(id, r?.data); };
    return { id, get, set: data => run(sb.from('docs').upsert({ collection: c, id, data, updated_at: new Date().toISOString() })), delete: () => run(sb.from('docs').delete().eq('collection', c).eq('id', id)), onSnapshot: (a, b) => watch(c, get, a, b) };
  };
  const b64 = async blob => new Promise((y, n) => { const r = new FileReader(); r.onload = () => y(r.result.split(',')[1]); r.onerror = n; r.readAsDataURL(blob); });
  return {
    db: { collection: c => ({ ...query(c), doc: id => doc(c, id) }) },
    ready: async () => !!(await sb.auth.getSession()).data.session,
    sign: async (up, email, password) => {
      let r; try { r = up ? await sb.auth.signUp({ email, password }) : await sb.auth.signInWithPassword({ email, password }); } catch { return 'אין חיבור לשרת. בדקו את האינטרנט.'; }
      if (r.data?.session) return '';
      const c = r.error?.code || '';
      if (up && !r.error) return 'החשבון נוצר, אבל צריך לכבות את Confirm email ב-Supabase.';
      if (c === 'invalid_credentials') return 'המייל או הסיסמה לא נכונים.';
      if (c === 'user_already_exists') return 'כבר יש חשבון למייל הזה. לחצו על כניסה.';
      if (c === 'weak_password') return 'הסיסמה חלשה מדי. בחרו סיסמה ארוכה יותר.';
      if (c === 'email_not_confirmed' || c === 'email_address_not_authorized') return 'צריך לכבות את Confirm email ב-Supabase.';
      if (/rate_limit/.test(c)) return 'יותר מדי ניסיונות. נסו שוב בעוד כמה דקות.';
      return up && r.error?.status >= 500 ? 'המייל הזה לא ברשימת המוזמנים.' : 'לא הצלחנו. בדקו את החיבור ונסו שוב.';
    },
    signOut: () => sb.auth.signOut({ scope: 'local' }),
    people: async () => { const me = (await sb.auth.getSession()).data.session?.user?.id; return (await run(sb.from('members').select('name,col,sort,uid').order('sort'))).map(m => ({ id: m.name, name: m.name, col: m.col, mine: m.uid === me })); },
    savePrices: async (text, info) => run(sb.rpc('save_prices', { p_gz: await b64(await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).blob()), p_info: info })),
    loadPrices: async at => {
      const box = await caches.open('prices').catch(() => null), key = './prices-' + at; const hit = await box?.match(key); if (hit) return hit.text();
      const gz = (await run(sb.from('price_file').select('gz').eq('id', 1).single())).gz, bytes = Uint8Array.from(atob(gz), c => c.charCodeAt(0));
      const text = await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
      if (box) { for (const k of await box.keys()) await box.delete(k); await box.put(key, new Response(text)).catch(() => {}); } return text;
    },
    pushTest: async endpoint => { const { data, error } = await sb.functions.invoke('push', { body: { endpoint } }); return !error && !!data?.ok; },
    pushNotes: () => sb.functions.invoke('note-push', { body: {} }).catch(() => {}),
    mail: async body => { const { data, error } = await sb.functions.invoke('mail', { body }); if (error) throw error; return data; },
    laptopKey: async () => ({ url: URL_, apikey: KEY, key: await run(sb.rpc('new_upload_key')) })
  };
})();

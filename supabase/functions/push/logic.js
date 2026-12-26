// Pure parts of the notifications: what to say, and how a message is encrypted for a phone (RFC 8291, RFC 8292).
export const b64u = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const unb = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const te = new TextEncoder(), cat = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
const hkdf = async (salt, ikm, info, n) => new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']), n * 8));

export async function encrypt(text, sub) {
  const ua = unb(sub.keys.p256dh), auth = unb(sub.keys.auth), kp = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const as = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey)), pub = await crypto.subtle.importKey('raw', ua, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const secret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: pub }, kp.privateKey, 256)), salt = crypto.getRandomValues(new Uint8Array(16));
  const ikm = await hkdf(auth, secret, cat(te.encode('WebPush: info\0'), ua, as), 32);
  const key = await crypto.subtle.importKey('raw', await hkdf(salt, ikm, te.encode('Content-Encoding: aes128gcm\0'), 16), 'AES-GCM', false, ['encrypt']);
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: await hkdf(salt, ikm, te.encode('Content-Encoding: nonce\0'), 12) }, key, cat(te.encode(text), new Uint8Array([2]))));
  return cat(salt, new Uint8Array([0, 0, 16, 0, 65]), as, data);
}
export async function vapid(endpoint, jwk, pub, sub, now = Date.now()) {
  const h = b64u(te.encode('{"typ":"JWT","alg":"ES256"}')), p = b64u(te.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 43200, sub })));
  const k = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  return `vapid t=${h}.${p}.${b64u(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, k, te.encode(h + '.' + p)))}, k=${pub}`;
}
// Only the real push services of browsers, never another address.
export const okEndpoint = u => { try { const x = new URL(u); return x.protocol === 'https:' && /(^|\.)(push\.apple\.com|fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)$/.test(x.hostname); } catch { return false; } };

const SH = ['שופרסל', 'רמי לוי', 'מחסני השוק'], DAY = 864e5;
export const names = (l, n = 3) => { const u = [...new Set(l)]; return u.length <= n ? u.join(', ') : u.slice(0, n).join(', ') + ` ועוד ${u.length - n}`; };
// Bought in two orders or more, and at least once in the last two.
export function staples(orders) {
  const o = [...orders].sort((a, b) => b.at - a.at), n = {};
  for (const x of o) for (const k in x.items || {}) if (!k.startsWith('free-')) n[k] = (n[k] || 0) + 1;
  return Object.keys(n).filter(k => n[k] > 1 && o.slice(0, 2).some(x => k in (x.items || {}))).sort((a, b) => n[b] - n[a]);
}
const itemKey = x => `item:${x.id}:${x.at}`;
// New items of the other person, once they stopped adding for a minute. Older than maxAge are marked without a message.
export function listNews(items, sent, now, maxAge = 18e5) {
  const fresh = items.filter(x => !sent.has(itemKey(x))), quiet = fresh.filter(x => !x.by || now - x.at > maxAge), mark = quiet.map(itemKey), out = [], by = {};
  for (const x of fresh) if (!quiet.includes(x)) (by[x.by] ||= []).push(x);
  for (const w in by) { const l = by[w], last = Math.max(...l.map(x => x.at)), first = Math.min(...l.map(x => x.at)); if (now - last < 6e4 && now - first < 6e5) continue; mark.push(...l.map(itemKey)); out.push({ from: w, title: 'הרשימה שלנו', body: `${w}: ${l.length === 1 ? 'נוסף' : 'נוספו'} ${names(l.sort((a, b) => a.at - b.at).map(x => x.name || 'מוצר'))}`, tag: 'list' }); }
  return { mark, out };
}
export const barOf = (id, d) => d?.bar || (/^g\d{8,14}$/.test(id) ? id.slice(1) : '');
export function promoNews(bars, prices, sent, today) {
  const mark = [], txt = [];
  for (const r of prices.items || []) { if (!bars.has(String(r[0]))) continue; for (let i = 0; i < 3; i++) { const t = r[6 + i]; if (!Array.isArray(t) || !(t[1] > 0) || !(t[2] > 0) || (t[4] && t[4] < today)) continue; const k = `promo:${r[0]}:${i}:${t[1]}:${t[2]}:${t[4] || ''}`; if (sent.has(k)) continue; mark.push(k); txt.push(`${bars.get(String(r[0])) || r[1]}: ${t[1]} ב-${(+t[2]).toFixed(2)} ₪ ב${SH[i]}`); } }
  return { mark, out: txt.length ? { title: txt.length === 1 ? 'מבצע על מוצר שאתם קונים' : `${txt.length} מבצעים על מה שאתם קונים`, body: txt.slice(0, 3).join('\n') + (txt.length > 3 ? `\nועוד ${txt.length - 3}` : ''), tag: 'promo' } : null };
}
// Usual gap between orders of the same product. Said once per purchase, and only if it is not on the list already.
export function outNews(orders, onList, sent, now) {
  const mark = [], nm = [], o = [...orders].sort((a, b) => a.at - b.at);
  for (const k of staples(orders)) { const at = o.filter(x => k in (x.items || {})).map(x => x.at), gap = (at[at.length - 1] - at[0]) / (at.length - 1), last = at[at.length - 1]; if (gap < 3 * DAY || now - last < gap * .9 || onList.has(k)) continue; const key = `out:${k}:${last}`; if (sent.has(key)) continue; mark.push(key); nm.push([...o].reverse().map(x => x.items?.[k]?.name).find(Boolean) || 'מוצר'); }
  return { mark, out: nm.length ? { title: 'כנראה נגמר בבית', body: `${names(nm, 4)}. להוסיף לרשימה?`, tag: 'out' } : null };
}

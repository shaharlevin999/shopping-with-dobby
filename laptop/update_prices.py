"""Builds prices.json for the grocery list app from the chains' official public price files. Read-only, no login to any shopping account."""
import base64, gzip, html, json, re, sys
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace as Row
import httpx
import israeli_prices as ilp
from israeli_prices.core.http import HttpClient
from israeli_prices.chains.shufersal import BASE_URL, _BLOB_LINK_RE

STORES = [("shufersal", "shufersal", "413"), ("rami_levy", "rami-levy", "39"), ("mahsanei_hashuk", "mahsanei-hashuk", "97")]
ONLINE = re.compile(r"אינטרנט|אונליין|online", re.I)


BACKUP = "https://raw.githubusercontent.com/1003115406-hub/Price-comparison/main/docs/data/"
BACKUP_ID = {"rami_levy": "rami-levy-039", "mahsanei_hashuk": "mahsanei-hashuk-001"}
HERE = Path(__file__).resolve().parent


def backup(key):
    """Public copy of the same official files, usually a few days old. Used only when the chain's own site has nothing."""
    get = lambda p: HttpClient(timeout=60, retries=2).get(BACKUP + p).json()
    sid, stores = BACKUP_ID[key], get("stores.json")
    stores = stores if isinstance(stores, list) else stores.get("stores", stores)
    info = next(x for x in (stores.values() if isinstance(stores, dict) else stores) if x.get("id") == sid)
    date = datetime.strptime(info["file_date"], "%d.%m.%Y").strftime("%Y-%m-%d")
    try:
        promos = get(f"promos/{sid}.json")["p"]
    except Exception:
        promos = {}
    today, rows, groups = datetime.now().strftime("%Y-%m-%d"), [], {}
    for code, name, brand, cents, *x in get(f"prices/{sid}.json")["rows"]:
        x, price = (x[0] if x else {}), cents / 100
        best, mine = None, []
        for p in promos.get(code, []):
            n, t = p.get("q"), (p.get("t") or 0) / 100
            if p.get("c"):
                continue
            if isinstance(n, int) and 2 <= n <= 24 and t > 0 and p.get("e", "") >= today and not x.get("w"):
                mine.append(groups.setdefault((n, round(t, 2), str(p.get("d", ""))[:80], p["e"]), len(groups)))
            if isinstance(n, int) and 1 <= n <= 24 and p.get("e", "") >= today and 0.2 * n * price < t < n * price and (best is None or t / n < best[1] / best[0]):
                best = [n, round(t, 2), str(p.get("d", ""))[:80], p["e"]]
        rows.append([code.split(":")[-1] if ":" in code else (code[1:] if len(code) == 14 and code[0] == "0" else code), name, brand or "", x.get("q") or 0, x.get("u") or "", 1 if x.get("w") else 0, price, best if not x.get("w") else None, 1 if ":" in code else 0, mine])
    if len(rows) < 1000:
        raise RuntimeError("backup looks incomplete")
    return date, rows, [list(g) for g in groups]


def older(key):
    """Newest of: my own last good copy, the public backup."""
    found = []
    f = HERE / f"last_{key}.json"
    if f.exists():
        d = json.loads(f.read_text(encoding="utf-8")); found.append((d["date"], d["rows"], d.get("promos", []), "my last copy"))
    if key in BACKUP_ID:
        try:
            found.append((*backup(key), "public backup"))
        except Exception as e:
            say(f"  backup for {key} not available: {e}")
    return max(found, key=lambda x: x[0]) if found else None


def my_key():
    """Newest key file here, also when the browser saved it as 'dobby_key (1).json'."""
    f = sorted(HERE.glob("dobby_key*.json"), key=lambda x: x.stat().st_mtime)
    return json.loads(f[-1].read_text(encoding="utf-8-sig")) if f else None


def key_refused():
    """Asks the server with an empty file: a good key gets 'bad price file', an old key gets 401. Nothing is saved."""
    try:
        k = my_key()
        return bool(k) and httpx.post(k["url"] + "/rest/v1/rpc/upload_prices", headers={"apikey": k["apikey"]}, timeout=30,
                                      json={"p_key": k["key"], "p_gz": "", "p_info": {}}).status_code in (401, 403)
    except Exception:
        return False


def upload(text, info):
    """Send the prices to the family app. The key only allows replacing the price file, nothing else."""
    k = my_key()
    if not k:
        return say("dobby_key.json is not in this folder, so load prices.json in the app by hand.")
    r = httpx.post(k["url"] + "/rest/v1/rpc/upload_prices", headers={"apikey": k["apikey"]}, timeout=120,
                   json={"p_key": k["key"], "p_gz": base64.b64encode(gzip.compress(text.encode("utf-8"), mtime=0)).decode(), "p_info": info})
    if r.status_code < 300:
        say("UPLOADED: the app has the new prices.")
    else:
        say(f"UPLOAD FAILED ({r.status_code}). {'Create a new laptop key in the app.' if r.status_code in (401, 403) else 'Try again later.'}")


def say(t):
    print(datetime.now().strftime("%H:%M:%S"), t, flush=True)


def fetch(slug, kind, sid=None):
    """Newest file of one kind. Shufersal is asked for the one store directly, which saves many listing pages."""
    a = ilp.get_adapter(slug)
    a.client = HttpClient(timeout=90, retries=1)
    if slug == "shufersal":
        page = a.client.get(f"{BASE_URL}/FileObject/UpdateCategory", params={"catID": 2 if kind == ilp.FileType.PRICE_FULL else 4, "storeId": int(sid)}).text
        links = [html.unescape(u) for u in _BLOB_LINK_RE.findall(page)]
        links = [u for u in links if f"-{int(sid):03d}-" in u.split("?")[0]]
        if not links:
            raise RuntimeError("no file listed for the online store")
        return ilp.parse(a.client.get(links[0]).content)
    try:
        ref = a.latest(kind, store_id=sid)
    except ilp.FileNotFound:
        seen = list(a.iter_files())
        from collections import Counter
        say("  full-price files by store: " + json.dumps(dict(Counter(f"{f.store_id}" for f in seen if f.name.lower().startswith("pricefull"))), ensure_ascii=False)[:900])
        mine = [f.name for f in seen if f.store_id and f.store_id.isdigit() and int(f.store_id) == int(sid or -1)]
        raise RuntimeError(f"the chain lists {len(seen)} files now, {len(mine)} for store {sid}. Examples: {', '.join((mine or [f.name for f in seen])[:3]) or 'none'}")
    return ilp.parse(a.download(ref))


def shared(f, now):
    """Multi-buy offers for everyone, each with all the products that count towards it. Returns (offers, {item code: [offer numbers]})."""
    groups, mine = {}, {}
    for p in f.promotions:
        club = re.match(r"\s*(\d+)", p.club_id or "0")
        if p.is_coupon or (club and int(club[1]) != 0) or (p.start_time and p.start_time > now) or (p.end_time and p.end_time < now) or (p.min_purchase_amount or 0) > 0:
            continue
        for it in p.items:
            n, t = it.min_qty or p.min_qty, it.discounted_price or p.discounted_price
            if it.is_gift_item or (it.min_purchase_amount or 0) > 0 or not n or not t or n != int(n) or not 2 <= n <= 24:
                continue
            k = (p.promotion_id, it.group_id, int(n), round(float(t), 2), (p.description or "")[:80], p.end_time.strftime("%Y-%m-%d") if p.end_time else "")
            g = mine.setdefault(it.item_code.strip(), [])
            i = groups.setdefault(k, len(groups))
            if i not in g:
                g.append(i)
    return [list(k[2:]) for k in groups], mine


def ean_ok(c):
    d = [int(x) for x in c]
    return len(d) == 13 and (10 - sum(x * (3 if i % 2 else 1) for i, x in enumerate(d[:12])) % 10) % 10 == d[12]


def promo(rows, price, now):
    """Best simple public offer: buy n for total t. Anything unclear is left for the agent to check."""
    best = None
    for p, it in rows:
        club = re.match(r"\s*(\d+)", p.club_id or "0")
        if p.is_coupon or (club and int(club[1]) != 0) or (p.start_time and p.start_time > now) or (p.end_time and p.end_time < now) or it.is_gift_item or (it.min_purchase_amount or p.min_purchase_amount or 0) > 0:
            continue
        n, t = it.min_qty or p.min_qty, it.discounted_price or p.discounted_price
        if not n or not t or n != int(n) or not 1 <= n <= 24:
            continue
        n, t = int(n), float(t)
        if 0.2 * n * price < t < n * price and (best is None or t / n < best[1] / best[0]):
            best = [n, round(t, 2), (p.description or "")[:80], p.end_time.strftime("%Y-%m-%d") if p.end_time else ""]
    return best


def main():
    say("Version 4, uploads by itself")
    if key_refused():
        say("STOPPED: dobby_key.json is old. On this computer, in the app, press the laptop button once,")
        say("put the new dobby_key.json in this folder, and run again.")
        return 1
    now, data, used, dates, offers = datetime.now(), {}, {}, {}, {}
    for key, slug, sid in STORES:
        say(f"Loading {key} (can take a few minutes)...")
        try:
            if sid is None:
                found = [s for s in fetch(slug, ilp.FileType.STORES).stores if ONLINE.search(s.name or "")]
                if not found:
                    raise RuntimeError("online store not found in the store list")
                sid = found[0].store_id
                say(f"  online store: {sid} {found[0].name}")
            items = fetch(slug, ilp.FileType.PRICE_FULL, sid).items
            try:
                pf = fetch(slug, ilp.FileType.PROMO_FULL, sid)
                promos, (groups, mine) = pf.by_item_code(), shared(pf, now)
            except Exception as e:
                promos, groups, mine = {}, [], {}; say(f"  {key}: no promotions ({e})")
            rows = [[i.item_code.strip(), i.name.strip(), (i.manufacturer or "").strip(), float(i.quantity or 0), (i.unit_qty or "").strip(), 1 if i.is_weighted else 0, float(i.price), promo(promos.get(i.item_code, []), float(i.price), now) if not i.is_weighted else None, 0, mine.get(i.item_code, []) if not i.is_weighted else []] for i in items if i.price and i.price >= 0.2 and i.name]
            if not rows:
                raise RuntimeError("the file is empty")
            offers[key] = groups
            data[key], dates[key] = rows, now.strftime("%Y-%m-%d")
            (HERE / f"last_{key}.json").write_text(json.dumps({"date": dates[key], "rows": rows, "promos": groups}, ensure_ascii=False), encoding="utf-8")
            used[key] = sid
            say(f"OK {key}: {len(data[key])} products")
        except Exception as e:
            say(f"{key}: today's official file is not available ({str(e)[:110]})")
            o = older(key)
            if o:
                dates[key], data[key], offers[key], src = o
                used[key] = src
                say(f"OK {key}: {len(data[key])} products from {src}, prices of {dates[key]}")
            else:
                say(f"FAILED {key}: no prices at all")
    if not data:
        print("No prices were loaded. Check the internet connection and try again."); return 1
    full = {r[0] for v in data.values() for r in v if len(r[0]) == 13}
    out = {}
    for n, (key, _, _) in enumerate(STORES):
        for c, name, brand, qty, unit, w, price, pr, local, *more in data.get(key, []):
            if w or local or len(c) < 8:
                long = "729000" + c.zfill(7) if c.isdigit() and len(c) <= 7 else ""
                c = long if not w and long in full and ean_ok(long) else f"{key}:{c}"
            row = out.setdefault(c, [c, name, brand, qty, unit, w] + [0 if s[0] in used and used[s[0]] != "public backup" else None for s in STORES])
            row[6 + n] = [price] + (pr or []) + ([0, 0, "", ""] if more and more[0] and not pr else []) + ([more[0]] if more and more[0] else [])
    res = {"v": 1, "date": now.strftime("%Y-%m-%d"), "stores": used, "dates": dates, "promos": offers, "items": list(out.values())}
    f = HERE / "prices.json"
    text = json.dumps(res, ensure_ascii=False, separators=(",", ":"))
    f.write_text(text, encoding="utf-8")
    print(f"\nDONE: {len(out)} products in {f}")
    if "shufersal" in data or len(data) > 1:
        upload(text, {"date": res["date"], "dates": dates, "products": len(out)})
    return 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.exit(main())

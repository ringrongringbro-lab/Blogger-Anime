// Hindi Anime API - Cloudflare Worker + D1
// Secrets: ADMIN_PASSWORD, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN, BLOG_ID
// Vars: SITE (apni site ka link), BIND_IP ("0" likhoge to IP lock band)
const H = {"access-control-allow-origin": "*", "access-control-allow-headers": "content-type,x-admin", "access-control-allow-methods": "GET,POST,OPTIONS"};
const J = (o, s = 200) => new Response(JSON.stringify(o), {status: s, headers: {...H, "content-type": "application/json"}});
const now = () => Math.floor(Date.now() / 1000);
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("");
const sha = async s => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
const rnd = () => hex(crypto.getRandomValues(new Uint8Array(16)));
const esc = t => String(t == null ? "" : t).replace(/[&<>"]/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;"}[c]));
const cap = t => String(t).trim().replace(/\s+/g, " ").replace(/\b\w/g, c => c.toUpperCase());
const slug = (n, y) => String(n).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") + "-" + (y || "na");
const fp = async (req, env) => sha((req.headers.get("user-agent") || "") + (env.BIND_IP == "0" ? "" : req.headers.get("cf-connecting-ip") || ""));
const kv = async (env, k) => ((await env.DB.prepare("SELECT v FROM kv WHERE k=?").bind(k).first()) || {}).v || "";
const minSec = async (env, sid) => sid ? (((await env.DB.prepare("SELECT min_sec FROM shorteners WHERE id=?").bind(sid).first()) || {}).min_sec ?? 20) : 0;

// ---------- Blogger ----------
let GT = {t: "", e: 0};
async function gtok(env) {
  if (GT.t && GT.e > Date.now()) return GT.t;
  const r = await fetch("https://oauth2.googleapis.com/token", {method: "POST", body: new URLSearchParams({client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, refresh_token: env.GOOGLE_REFRESH_TOKEN, grant_type: "refresh_token"})});
  const d = await r.json();
  if (!d.access_token) throw "Google login fail: " + (d.error_description || d.error || "");
  GT = {t: d.access_token, e: Date.now() + (d.expires_in - 120) * 1000};
  return GT.t;
}
async function bl(env, method, path, body) {
  const r = await fetch(`https://www.googleapis.com/blogger/v3/blogs/${env.BLOG_ID}/posts${path}`, {method, headers: {authorization: "Bearer " + await gtok(env), "content-type": "application/json"}, body: body ? JSON.stringify(body) : undefined});
  if (!r.ok) throw "Blogger error: " + (await r.text()).slice(0, 200);
  return method == "DELETE" ? {} : r.json();
}
const labels = (o, code) => [cap(o.cat), ...[...new Set(String(o.genres || "").split(/[,#]/).map(cap).filter(Boolean))].map(g => "genre:" + g), ...(o.year ? ["year:" + o.year] : []), "code:" + code];
const content = o => `<img src="${esc(o.img)}" alt="${esc(o.name)}"/><p>${esc(o.story || "")}</p>`;
async function upPost(env, o) {
  if (!o.name || !o.cat) throw "Name aur category chahiye";
  const code = slug(o.name, o.year), body = {title: o.name, content: content(o), labels: labels(o, code)};
  if (!env.GOOGLE_REFRESH_TOKEN) {
    // Simple mode: Blogger me post haath se banti hai, yahan sirf code register hota hai
    await env.DB.prepare("INSERT INTO posts(code,bid,name) VALUES(?,?,?) ON CONFLICT(code) DO UPDATE SET name=excluded.name").bind(code, "manual", o.name).run();
    return {code, manual: 1, title: body.title, labels: body.labels.join(", "), html: body.content};
  }
  const r = await env.DB.prepare("SELECT bid FROM posts WHERE code=?").bind(code).first();
  if (r) { await bl(env, "PUT", "/" + r.bid, body); return {code, updated: 1}; }
  const p = await bl(env, "POST", "", body);
  await env.DB.prepare("INSERT INTO posts(code,bid,name) VALUES(?,?,?)").bind(code, p.id, o.name).run();
  return {code};
}

// ---------- Return page (shortener ke baad) ----------
const page = b => new Response(`<!doctype html><html lang=hi><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><meta name=robots content=noindex><title>Hindi Anime</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#05080f;color:#f1f5f9;font:16px system-ui;padding:16px;text-align:center}div{background:#0d111b;border:1px solid #16312d;border-radius:20px;padding:26px;max-width:380px;width:100%}h2{font-size:19px;color:#00ff88;margin:0}.b,button{display:block;width:100%;margin-top:18px;padding:16px;border:1px solid #00ff88;border-radius:14px;font:800 16px system-ui;color:#f1f5f9;text-decoration:none;background:linear-gradient(90deg,#00ff88 var(--p,0%),#141b29 var(--p,0%));user-select:none;-webkit-user-select:none;touch-action:none;-webkit-touch-callout:none;box-sizing:border-box}p{color:#ff4d6a}</style><div>${b}</div>`, {headers: {"content-type": "text/html;charset=utf-8", "cache-control": "no-store"}});
async function ret(req, env, t) {
  const r = await env.DB.prepare("SELECT * FROM tokens WHERE t=?").bind(t).first(), site = env.SITE || "/";
  let bad = "";
  if (!r || r.used || !r.started) bad = "Ye link ab kaam nahi karta. Site par jaake dobara try karo.";
  else if (r.h != await fp(req, env)) bad = "Ye link usi device aur network par kholo jahan se start kiya tha.";
  else if (now() - r.started > 1800) bad = "Time khatam ho gaya. Dobara try karo.";
  else if (now() - r.started < await minSec(env, r.sid)) {
    await env.DB.prepare("UPDATE tokens SET used=1 WHERE t=?").bind(t).run();
    bad = "Aapne bypass kiya hai, dubara kijiye solve.";
  }
  if (bad) return page(`<h2>&#9888; ${bad}</h2><a class=b href="${esc(site)}">Site par wapas jao</a>`);
  await env.DB.prepare("UPDATE tokens SET landed=? WHERE t=?").bind(now(), t).run();
  return page(`<h2>Link lene ke liye 5 second dabake rakho</h2><button id=hb>Dabake rakho</button><p id=m></p><script>
const b=document.getElementById("hb"),m=document.getElementById("m");let s=0,iv=0;
function stop(){clearInterval(iv);iv=0;b.style.setProperty("--p","0%")}
b.addEventListener("pointerdown",e=>{e.preventDefault();if(iv)return;s=Date.now();iv=setInterval(()=>{const p=Math.min(100,(Date.now()-s)/50);b.style.setProperty("--p",p+"%");if(p>=100){clearInterval(iv);iv=0;fin()}},50)});
["pointerup","pointerleave","pointercancel"].forEach(v=>b.addEventListener(v,()=>{if(!b.disabled)stop()}));
b.oncontextmenu=e=>e.preventDefault();
async function fin(){b.disabled=true;b.textContent="Link aa raha hai...";try{const r=await fetch("/api/dl/finish",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({t:"${t}"})}),d=await r.json();if(d.link){b.textContent="Link kholo";b.disabled=false;b.onclick=()=>location.href=d.link;location.href=d.link}else{m.textContent=d.error||"Error";b.style.display="none"}}catch(e){m.textContent="Dobara try karo"}}
</script>`);
}

// ---------- Admin ----------
async function admin(req, env, a) {
  if (req.method != "POST") return J({error: "POST only"}, 405);
  if (await sha(req.headers.get("x-admin") || "") != await sha(env.ADMIN_PASSWORD || "\u0000")) return J({error: "Galat password"}, 401);
  const b = await req.json().catch(() => ({})), D = env.DB;
  switch (a) {
    case "ping": return J({ok: 1});
    case "posts": return J((await D.prepare("SELECT code,name FROM posts ORDER BY rowid DESC LIMIT 3000").all()).results);
    case "addPost": return J(await upPost(env, b));
    case "bulkPosts": {
      let ok = 0; const err = [], out = [];
      for (const o of b.items || []) { try { out.push(await upPost(env, o)); ok++; } catch (e) { err.push(o.name + ": " + e); } }
      return J({ok, err, out});
    }
    case "delPost": {
      const r = await D.prepare("SELECT bid FROM posts WHERE code=?").bind(b.code).first();
      if (r && r.bid != "manual") await bl(env, "DELETE", "/" + r.bid).catch(() => {});
      await D.batch([D.prepare("DELETE FROM posts WHERE code=?").bind(b.code), D.prepare("DELETE FROM episodes WHERE code=?").bind(b.code)]);
      return J({ok: 1});
    }
    case "setImage": {
      const r = await D.prepare("SELECT bid,name FROM posts WHERE code=?").bind(b.code).first();
      if (!r) return J({error: "Post nahi mili"}, 404);
      if (r.bid == "manual") return J({error: "Is post ki image Blogger editor me badlo"}, 400);
      const p = await bl(env, "GET", "/" + r.bid);
      await bl(env, "PATCH", "/" + r.bid, {content: (p.content || "").replace(/<img[^>]*>/, `<img src="${esc(b.img)}" alt="${esc(r.name)}"/>`)});
      return J({ok: 1});
    }
    case "eps": return J((await D.prepare("SELECT id,season,ep,quality,dl,pl FROM episodes WHERE code=? ORDER BY season,CAST(ep AS INTEGER),quality").bind(b.code).all()).results);
    case "addEps": {
      const st = D.prepare("INSERT INTO episodes(code,season,ep,quality,dl,pl) VALUES(?,?,?,?,?,?) ON CONFLICT(code,season,ep,quality) DO UPDATE SET dl=excluded.dl,pl=excluded.pl");
      const all = b.items || [], L = all.filter(o => o.code && /^https?:\/\//.test(o.l) && ["FHD", "HD", "SD"].includes(o.q));
      for (let i = 0; i < L.length; i += 50) await D.batch(L.slice(i, i + 50).map(o => st.bind(o.code, +o.s || 1, String(o.e), o.q, o.l, o.pl || "")));
      return J({ok: L.length, skip: all.length - L.length});
    }
    case "delEp": await D.prepare("DELETE FROM episodes WHERE id=?").bind(+b.id).run(); return J({ok: 1});
    case "shList": return J((await D.prepare("SELECT id,url,min_sec,substr(api,1,3) AS a FROM shorteners ORDER BY id").all()).results);
    case "shAdd": {
      if (((await D.prepare("SELECT COUNT(*) c FROM shorteners").first()) || {}).c >= 3) return J({error: "Max 3 shortener"}, 400);
      if (!/^https?:\/\//.test(b.url || "") || !b.api) return J({error: "URL aur API id zaroori hai"}, 400);
      await D.prepare("INSERT INTO shorteners(url,api,min_sec) VALUES(?,?,?)").bind(b.url.trim(), b.api.trim(), +b.min || 20).run();
      return J({ok: 1});
    }
    case "shDel": await D.prepare("DELETE FROM shorteners WHERE id=?").bind(+b.id).run(); return J({ok: 1});
    case "getSet": return J({channel: await kv(env, "channel"), popup: await kv(env, "popup")});
    case "setSet": {
      const st = D.prepare("INSERT INTO kv(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v");
      await D.batch([st.bind("channel", b.channel || ""), st.bind("popup", b.popup || "")]);
      return J({ok: 1});
    }
  }
  return J({error: "unknown"}, 404);
}

// ---------- Router ----------
export default {
  async fetch(req, env) {
    if (req.method == "OPTIONS") return new Response(null, {headers: H});
    const u = new URL(req.url), p = u.pathname, D = env.DB;
    try {
      if (p == "/api/meta") return J({channel: await kv(env, "channel"), popup: await kv(env, "popup")});
      if (p == "/api/episodes") {
        const r = await D.prepare("SELECT id,season,ep,quality,(pl<>'') AS hp FROM episodes WHERE code=? ORDER BY season,CAST(ep AS INTEGER)").bind(u.searchParams.get("code") || "").all();
        return J(r.results.map(e => ({...e, hp: !!e.hp})));
      }
      if (p == "/api/dl/start" && req.method == "POST") {
        const b = await req.json(), e = await D.prepare("SELECT id,pl FROM episodes WHERE id=?").bind(+b.id).first();
        if (!e || !["dl", "play"].includes(b.k) || (b.k == "play" && !e.pl)) return J({error: "not found"}, 404);
        const t = rnd();
        await D.batch([D.prepare("DELETE FROM tokens WHERE created<?").bind(now() - 3600), D.prepare("INSERT INTO tokens(t,eid,k,h,created) VALUES(?,?,?,?,?)").bind(t, e.id, b.k, await fp(req, env), now())]);
        return J({t});
      }
      if (p == "/api/dl/go" && req.method == "POST") {
        const b = await req.json(), r = await D.prepare("SELECT * FROM tokens WHERE t=?").bind(String(b.t)).first();
        if (!r || r.used || r.started || r.h != await fp(req, env)) return J({error: "invalid"}, 400);
        const S = (await D.prepare("SELECT * FROM shorteners ORDER BY id").all()).results, dest = u.origin + "/r/" + r.t, n = +b.n || 0;
        let url = "", sid = 0;
        if (!S.length) url = dest;
        else for (let i = 0; i < S.length && !url; i++) {
          const s = S[(n + i) % S.length];
          try {
            const q = s.url + (s.url.includes("?") ? "&" : "?") + "api=" + encodeURIComponent(s.api) + "&url=" + encodeURIComponent(dest);
            const d = await (await fetch(q)).json(), l = d.shortenedUrl || d.shortened_url || d.short_url;
            if (l && /^https?:\/\//.test(l)) { url = l; sid = s.id; }
          } catch (e) {}
        }
        if (!url) return J({error: "shortener fail"}, 502);
        await D.prepare("UPDATE tokens SET started=?,sid=? WHERE t=? AND started IS NULL").bind(now(), sid, r.t).run();
        return J({url});
      }
      if (p == "/api/dl/finish" && req.method == "POST") {
        const b = await req.json(), r = await D.prepare("SELECT * FROM tokens WHERE t=?").bind(String(b.t)).first();
        if (!r || r.used || !r.landed || r.h != await fp(req, env) || now() - r.landed < 5 || now() - r.started < await minSec(env, r.sid))
          return J({error: "Aapne bypass kiya hai, dubara kijiye solve."}, 403);
        const c = await D.prepare("UPDATE tokens SET used=1 WHERE t=? AND used=0").bind(r.t).run();
        if (c.meta.changes != 1) return J({error: "Link pehle hi use ho chuka hai."}, 403);
        const e = await D.prepare("SELECT dl,pl FROM episodes WHERE id=?").bind(r.eid).first();
        return J({link: r.k == "play" ? e.pl : e.dl});
      }
      if (p.startsWith("/r/")) return ret(req, env, p.slice(3));
      if (p.startsWith("/api/admin/")) return admin(req, env, p.slice(11));
      return new Response("Hindi Anime API", {headers: H});
    } catch (e) { return J({error: String(e)}, 500); }
  }
};

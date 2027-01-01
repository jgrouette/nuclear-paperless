// Nuclear Paperless voice inbox: a tiny private mailbox that Siri and Claude drop activities into.
// Nuclear Paperless collects them the next time it opens or syncs, then clears them here.
// Every address contains the secret key, so only you (and the tools you give the address to) can use it.
//   POST /<KEY>/add        {"text":"must do call the dentist","list":"must","date":"tomorrow"}  (Siri Shortcut)
//   GET  /<KEY>/pending    -> waiting activities (Nuclear Paperless)
//   POST /<KEY>/ack        {"ids":[...]} -> remove collected ones (Nuclear Paperless)
//   POST /<KEY>/snapshot   private copy of the coming week's lists (Nuclear Paperless, after each sync)
//   GET  /<KEY>/snapshot   that copy as JSON (Claude Desktop's local connector reads it)
//   POST /<KEY>/remove     {"id":"<inbox id>"} take back an activity Claude added: deleted here if not yet collected,
//                          otherwise queued so the app removes it (the app only removes activities Claude added)
//   GET  /<KEY>/read       today's lists as text for Siri to speak  (?day=tomorrow, ?list=must|groceries|…)
//   GET  /<KEY>/anylist    your AnyList shopping lists and meal plan, read-only (secrets ANYLIST_EMAIL, ANYLIST_PASSWORD, ANYLIST_ENABLED=yes).
//                          Fetched from AnyList at most once an hour and shared by every device; paused for a day if AnyList refuses.
//   GET  /<KEY>/alstatus   AnyList sync status (never contacts AnyList)
//   GET  /<KEY>/meals      just the meal plan (yesterday to three weeks ahead)
//   GET  /<KEY>/links      calendar share links such as iCloud (secret CALENDAR_LINKS, one "Name = webcal://…" per line); ?i=N gives one .ics
//                          Unofficial: AnyList has no public API, so this may stop working if AnyList changes theirs.
//   POST /<KEY>/mcp        Claude's tools (MCP): read, add, change, tick off, delete, move and copy activities; create, rename, move
//                          and delete lists, list sections and projects. They work on the shared copy, so every device sees the change.
//                          a POST to the bare inbox address /<KEY> is treated the same way
//   GET  /<KEY>/sync?since=N  shared copy of all lists for every device (changed parts since N)
//   POST /<KEY>/sync       {b, items, lists}: save changes for one of 32 parts (newest change wins per activity/list)
//   GET|POST /<KEY>/photo?id=…  activity and recipe photos shared between devices
//   GET|POST /<KEY>/alrecipes  one-time copy of the AnyList recipes, taken from the next hourly visit (never an extra one)
//   GET  /<KEY>/pic?u=…    a recipe's picture from its web page (pictures only)
//   GET  /<KEY>/photos?q=… picture search at Pexels; off until the secret PEXELS_KEY is added. Only the search words are sent.
// Scrambled mode (app update 178+, off until it's turned on in the app's Settings): the same actions live under /s/<action>, and the key
//   travels in a header (Authorization: Bearer <key>) instead of the address. Siri and the Watch shortcut use /a/<key>/add, and their keys
//   can only add. Each device, Siri, the Watch shortcut and
//   Claude has its own key that can be cut off; only a fingerprint of each key is kept here. Lists, notes, photos and reminder names
//   arrive already scrambled and this worker can't read them. What Siri sends is scrambled here before it is stored.
// Setup: KV namespace bound as INBOX, secret SECRET_KEY (a long random string).
// Optional (recommended): a D1 database bound as DB. Everything except photos is then kept in D1, which allows
// 100,000 saves a day on the free plan instead of KV's 1,000. The first request copies what's in KV across by itself.

const CORS = {'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'GET,POST,OPTIONS','Access-Control-Allow-Headers':'Authorization,Content-Type,Accept,Mcp-Session-Id,Mcp-Protocol-Version'};
const json = (o, status=200) => new Response(JSON.stringify(o), {status, headers:{'Content-Type':'application/json', ...CORS}});
const LISTS = 'Day Plan, Work, Must Do, Should Do, Want to Do, or the name of one of your own lists (e.g. Groceries)';

// Recipes saved from a web page (the "Save Recipe" shortcut) start with these words. The app reads them; here only the short answer for the phone is made.
const isRecipe = t => /^\s*np recipe\b/i.test(t||'');
function recipeSaid(t){ let p; try { p = JSON.parse(t.replace(/^\s*np recipe\s*/i,'')); } catch { return 'Saved. Open Nuclear Paperless to finish it.'; }
  const r = p.r, name = String(r?.name || p.t || 'Recipe').replace(/<[^>]*>/g,'').replace(/&amp;/g,'&').slice(0,80); if (!r) return `Saved the page: ${name}. Open Nuclear Paperless to check the ingredients.`;
  const n = [].concat(r.recipeIngredient || r.ingredients || []).length; return `Saved: ${name}${n ? `, ${n} ingredients` : ''}. Open Nuclear Paperless to check it.`; }

async function add(env, {text, list, date, source, action, target}){
  const recipe = isRecipe(text); text = String(text||'').trim().slice(0, recipe ? 200000 : 1000); // a whole recipe is longer than an activity
  if (!text && action !== 'remove') return null;
  const id = `${Date.now().toString(36)}-${crypto.randomUUID().slice(0,8)}`;
  const entry = {id, text, list: list ? String(list).slice(0,80) : '', date: date ? String(date).slice(0,20) : '', source: String(source||'').slice(0,40), at: new Date().toISOString()};
  if (action === 'remove') Object.assign(entry, {action:'remove', target:String(target||'').slice(0,80)});
  const kept = env.safe?.on ? {id, x: await sealFor(env.safe.pub, JSON.stringify(entry))} : entry; // scrambled mode: only your devices can open it
  await env.INBOX.put('item:'+id, JSON.stringify(kept), {expirationTtl: 60*60*24*60}); // kept up to 60 days
  await env.INBOX.put('inbox:flag', '1'); // tells the app's check there is something waiting (saves a costly list every minute)
  return entry;
}

const TOOL = {
  name: 'add_to_nuclear_paperless',
  description: `Add an activity to Jason's Nuclear Paperless to-do app. Use list to choose where it goes: ${LISTS}. Use date for day lists (today, tomorrow, a weekday, or YYYY-MM-DD); default is today. Put a time at the start of text for Day Plan items, e.g. "2:00 PM - Site visit / Hall B".`,
  inputSchema: {type:'object', properties:{
    text: {type:'string', description:'The activity, e.g. "Call the dentist" or "9:00 AM - Standup / Zoom"'},
    list: {type:'string', description: LISTS},
    date: {type:'string', description:'today, tomorrow, a weekday name, or YYYY-MM-DD'},
    details: {type:'string', description:'Optional extra detail shown under the activity'}},
    required:['text']},
};

// ---- AnyList (unofficial, read-only) ----
// Minimal protobuf reader: only the few fields needed for shopping lists.
function pbRead(buf){
  const out = {}; let i = 0;
  const varint = () => { let r = 0n, sh = 0n, b; do { b = buf[i++]; r |= BigInt(b & 0x7f) << sh; sh += 7n; } while (b & 0x80); return r; };
  while (i < buf.length){
    const key = Number(varint()), no = key >>> 3, wt = key & 7; let v;
    if (wt === 0) v = varint();
    else if (wt === 1){ v = buf.subarray(i, i+8); i += 8; }
    else if (wt === 2){ const n = Number(varint()); v = buf.subarray(i, i+n); i += n; }
    else if (wt === 5){ v = buf.subarray(i, i+4); i += 4; }
    else throw new Error('Unsupported protobuf wire type ' + wt);
    (out[no] ||= []).push(v);
  }
  return out;
}
const pbStr = v => v ? new TextDecoder().decode(v) : '';
async function anylistTokens(env, fresh){
  let t = fresh ? null : JSON.parse(await env.INBOX.get('al:tokens') || 'null');
  if (t) return t;
  let clientId = await env.INBOX.get('al:client'); if (!clientId){ clientId = crypto.randomUUID(); await env.INBOX.put('al:client', clientId); }
  const old = JSON.parse(await env.INBOX.get('al:tokens:old') || 'null');
  let r;
  if (old?.refresh){
    const f = new FormData(); f.append('refresh_token', old.refresh);
    r = await fetch('https://www.anylist.com/auth/token/refresh', {method:'POST', body:f, headers:{'X-AnyLeaf-API-Version':'3'}});
  }
  if (!r || !r.ok){
    if (!env.ANYLIST_EMAIL || !env.ANYLIST_PASSWORD) throw new Error('AnyList sign-in is not set up');
    const f = new FormData(); f.append('email', env.ANYLIST_EMAIL); f.append('password', env.ANYLIST_PASSWORD);
    r = await fetch('https://www.anylist.com/auth/token', {method:'POST', body:f, headers:{'X-AnyLeaf-API-Version':'3'}});
    if (!r.ok) throw new Error(`AnyList sign-in failed (${r.status})`);
  }
  const j = await r.json();
  t = {access:j.access_token, refresh:j.refresh_token, clientId};
  await env.INBOX.put('al:tokens', JSON.stringify(t), {expirationTtl: 60*60*6});
  await env.INBOX.put('al:tokens:old', JSON.stringify(t));
  return t;
}
// AnyList is read at most once an hour, by this worker only, and every device gets that saved copy.
// It only runs when the secret ANYLIST_ENABLED is "yes". Any refusal from AnyList pauses it for a day,
// with no retries and no repeated sign-ins.
const AL_EVERY = 60*60*1000, AL_PAUSE = 60*60*24;
async function anylistCached(env){
  const cached = JSON.parse(await env.INBOX.get('al:data') || 'null');
  const stale = why => { if (cached) return {...cached.data, at:cached.at, stale:why}; throw new Error(why); };
  if (env.ANYLIST_ENABLED !== 'yes') return stale('AnyList sync is switched off');
  if (cached && Date.now() - cached.at < AL_EVERY) return {...cached.data, at:cached.at};
  const paused = await env.INBOX.get('al:pause'); if (paused) return stale('AnyList sync is paused: ' + paused);
  if (await env.INBOX.get('al:lock')) return stale('Refreshing'); // another request is already fetching
  await env.INBOX.put('al:lock', '1', {expirationTtl: 120});
  try {
    const data = await anylistData(env);
    const at = Date.now(); await env.INBOX.put('al:data', JSON.stringify({at, data}));
    return {...data, at};
  } catch(e){
    await env.INBOX.put('al:pause', e.message.slice(0,200), {expirationTtl: AL_PAUSE});
    return stale('AnyList sync is paused: ' + e.message);
  } // the lock clears itself after 2 minutes (no delete needed: saves a write every hour)
}
async function anylistData(env){
  const get = async t => fetch('https://www.anylist.com/data/user-data/get', {method:'POST', headers:{
    'X-AnyLeaf-API-Version':'3', 'X-AnyLeaf-Client-Identifier':t.clientId, authorization:'Bearer '+t.access}});
  let t = await anylistTokens(env), r = await get(t);
  if (r.status === 401){ await env.INBOX.delete('al:tokens'); t = await anylistTokens(env, true); r = await get(t); }
  if (!r.ok) throw new Error(`AnyList said ${r.status}`);
  const root = pbRead(new Uint8Array(await r.arrayBuffer()));
  // Shopping lists: PBUserDataResponse 1 -> ShoppingListsResponse 1 -> ShoppingList (1 id, 3 name, 4 items)
  const slr = root[1] ? pbRead(root[1][0]) : {};
  const lists = (slr[1]||[]).map(b => { const l = pbRead(b);
    return { id: pbStr(l[1]?.[0]), name: pbStr(l[3]?.[0]), items: (l[4]||[]).map(ib => { const it = pbRead(ib);
      const q = it[21] ? pbStr(pbRead(it[21][0])[1]?.[0]) : pbStr(it[18]?.[0]);
      return { id: pbStr(it[1]?.[0]), name: pbStr(it[4]?.[0]), details: pbStr(it[5]?.[0]), quantity: q, checked: !!(it[6] && it[6][0]),
        sort: it[17] ? Number(it[17][0]) : 0 }; }) }; });
  // Recipes: PBUserDataResponse 3 -> PBRecipeDataResponse 3 -> PBRecipe (1 id, 3 name)
  const rdr = root[3] ? pbRead(root[3][0]) : {};
  if (await env.INBOX.get('al:want')) try { await keepRecipes(env, root[3] ? root[3][0] : new Uint8Array(0)); } catch {} // asked for in the app: a one-time copy, from this same visit
  const recipes = new Map((rdr[3]||[]).map(b => { const x = pbRead(b); return [pbStr(x[1]?.[0]), pbStr(x[3]?.[0])]; }));
  // Meal plan: PBUserDataResponse 4 -> PBCalendarResponse (4 events, 6 labels)
  //   PBCalendarEvent: 1 id, 4 date (YYYY-MM-DD), 5 title, 7 recipeId, 8 labelId, 9 orderAdded, 11 labelSort, 17 isLeftover
  //   PBCalendarLabel: 1 id, 5 name, 6 sortIndex
  const cal = root[4] ? pbRead(root[4][0]) : {};
  const labels = new Map((cal[6]||[]).map(b => { const x = pbRead(b); return [pbStr(x[1]?.[0]), pbStr(x[5]?.[0])]; }));
  const from = localDate(env.TZ, -1), to = localDate(env.TZ, 21);
  const meals = (cal[4]||[]).map(b => { const e = pbRead(b);
    const date = pbStr(e[4]?.[0]).slice(0,10), recipe = recipes.get(pbStr(e[7]?.[0])) || '';
    return { id: pbStr(e[1]?.[0]), date, title: pbStr(e[5]?.[0]) || recipe, recipe, details: pbStr(e[6]?.[0]),
      label: labels.get(pbStr(e[8]?.[0])) || '', leftover: !!(e[17] && e[17][0]),
      sort: e[11] ? Number(e[11][0]) : e[9] ? Number(e[9][0]) : 0 }; })
    .filter(m => m.date >= from && m.date <= to && m.title)
    .sort((a,b) => a.date.localeCompare(b.date) || a.sort - b.sort);
  return {lists, meals};
}

// One-time copy of the recipes, always stored scrambled with the worker's own secret and removed once the app has it (or after a week)
const AL_REC = 'photo:x-alrecipes';
async function keepRecipes(env, bytes){ const iv = crypto.getRandomValues(new Uint8Array(12));
  await env.INBOX.put(AL_REC, cat(iv, new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM', iv}, await restKey(env), bytes))), {expirationTtl: 60*60*24*7}); await env.INBOX.delete('al:want'); }
async function alRecipes(req, env){
  const have = async () => { const v = await env.INBOX.get(AL_REC, 'arrayBuffer'); return v && new Uint8Array(v); };
  if (req.method === 'POST'){ const b = await req.json().catch(()=>({}));
    if (b.done){ await env.INBOX.delete(AL_REC); await env.INBOX.delete('al:want'); return json({state:'idle'}); }
    if (await have()) return json({state:'ready'});
    if (env.ANYLIST_ENABLED !== 'yes') return json({state:'bad', message:'AnyList sync is switched off.'});
    const paused = await env.INBOX.get('al:pause'); if (paused) return json({state:'bad', message:'AnyList sync is paused until tomorrow, so there is nothing to copy yet.'});
    await env.INBOX.put('al:want', '1', {expirationTtl: 60*60*24*7}); return json({state:'waiting'}); } // the next hourly visit brings it: no extra visit is made
  const v = await have(); if (!v) return json({state: await env.INBOX.get('al:want') ? 'waiting' : 'idle'});
  return new Response(await crypto.subtle.decrypt({name:'AES-GCM', iv:v.subarray(0,12)}, await restKey(env), v.subarray(12)), {headers:{'Content-Type':'application/octet-stream','Cache-Control':'no-store', ...CORS}});
}
// A recipe's picture, fetched here because web pages don't let other pages read their pictures. Pictures only, nothing is kept.
async function pic(req){
  let u; try { u = new URL(new URL(req.url).searchParams.get('u')||''); } catch { return json({ok:false}, 400); }
  if (u.protocol !== 'https:' || u.port || u.username || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(u.hostname)) return json({ok:false}, 400);
  let r; try { r = await fetch(u.href, {headers:{Accept:'image/*'}, redirect:'follow'}); } catch { return json({ok:false}, 502); }
  const t = (r.headers.get('Content-Type')||'').split(';')[0].toLowerCase(); if (!r.ok || !/^image\/(jpeg|png|webp|avif|gif)$/.test(t) || +(r.headers.get('Content-Length')||0) > 10000000) return json({ok:false}, 415);
  const buf = await r.arrayBuffer(); if (buf.byteLength > 10000000) return json({ok:false}, 413);
  return new Response(buf, {headers:{'Content-Type':t, 'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff', ...CORS}});
}
// Picture search (Pexels). Off until the secret PEXELS_KEY is added. Pexels is sent the search words and nothing else.
async function findPhotos(req, env){
  if (!env.PEXELS_KEY) return json({off:true});
  const q = (new URL(req.url).searchParams.get('q')||'').trim().slice(0,80); if (!q) return json({items:[]});
  const r = await fetch('https://api.pexels.com/v1/search?per_page=9&query=' + encodeURIComponent(q), {headers:{Authorization:env.PEXELS_KEY}});
  if (!r.ok) return json({ok:false, message: r.status === 401 || r.status === 403 ? 'Pexels did not accept the key. Check it in Cloudflare.' : r.status === 429 ? 'Too many searches this hour. Try again later.' : 'The picture search is not answering. Try again later.'}, 502);
  return json({items: ((await r.json()).photos||[]).map(p => ({thumb:p.src?.medium, url:p.src?.large, by:p.photographer||'', link:p.url, alt:p.alt||''})).filter(p => p.thumb && p.url)});
}

// ---- Reading lists back (Siri / Claude) ----
function localDate(tz, plusDays=0){
  const d = new Date(Date.now() + plusDays*86400000);
  return new Intl.DateTimeFormat('en-CA', {timeZone: tz || 'America/Toronto', year:'numeric', month:'2-digit', day:'2-digit'}).format(d);
}
const WD = ['sunday','monday','tuesday','wednesday','thursday','friday','saturday'];
function pickDay(snap, day){
  const w = String(day||'today').toLowerCase();
  if (/^\d{4}-\d{2}-\d{2}$/.test(w)) return w;
  if (w==='tomorrow') return localDate(snap.tz, 1);
  const i = WD.findIndex(d=>w.startsWith(d.slice(0,3)));
  if (i>=0){ for (let k=0;k<8;k++){ const ds = localDate(snap.tz,k); if (new Date(ds+'T12:00:00Z').getUTCDay()===i) return ds; } }
  return localDate(snap.tz, 0);
}
const spokenList = arr => arr.length<=1 ? (arr[0]||'') : arr.slice(0,-1).join('; ') + '; and ' + arr[arr.length-1];
function speak(snap, day, list){
  if (!snap) return 'Your lists have not been shared yet. Open Nuclear Paperless once while online.';
  const q = String(list||'').toLowerCase().replace(/\s+(list|section)$/,'').trim();
  if (q){
    const st = (snap.lists||[]).find(l=>l.name.toLowerCase()===q);
    if (st) return st.items.length ? `${st.name}: ${spokenList(st.items)}.` : `${st.name} is empty.`;
  }
  const date = pickDay(snap, day), d = (snap.days||{})[date];
  const when = date===localDate(snap.tz,0) ? 'Today' : date===localDate(snap.tz,1) ? 'Tomorrow' : new Date(date+'T12:00:00Z').toLocaleDateString('en-CA',{weekday:'long', timeZone:'UTC'});
  if (!d) return `${when} has nothing on it yet.`;
  const secs = d.sections || [];
  if (q){
    const key = /^(day ?plan|plan|schedule)$/.test(q)?'plan':/^work$/.test(q)?'work':/^must/.test(q)?'must':/^should/.test(q)?'should':/^want/.test(q)?'want':null;
    const sec = secs.find(x=> key ? x.key===key : x.name.toLowerCase()===q);
    if (sec) return sec.items.length ? `${when}, ${sec.name}: ${spokenList(sec.items)}.` : `${when}, ${sec.name} is clear.`;
  }
  const parts = [], counts = [];
  for (const x of secs){
    if (!x.items.length) continue;
    if (x.key==='should' || x.key==='want') counts.push(`${x.items.length} ${x.name}`);
    else parts.push(`${x.name}: ${spokenList(x.items)}.`);
  }
  if (!parts.length && !counts.length) return `${when} is clear. Nothing open.`;
  return `${when}. ${parts.join(' ')}${counts.length?` Also ${spokenList(counts)}.`:''}`;
}
const READ_TOOL = {
  name: 'read_nuclear_paperless',
  description: "Read Jason's open activities from his Nuclear Paperless to-do app. day: today, tomorrow, a weekday or YYYY-MM-DD (default today). list: optionally one list (Day Plan, Work, Must Do, Should Do, Want to Do, a project section, or a standing list like Groceries).",
  inputSchema: {type:'object', properties:{day:{type:'string'}, list:{type:'string'}}},
};

// ---- Claude: full control of your lists ----
// Claude reads and changes the same shared copy that the phone and PC sync with, so a change shows up on every
// device within about a minute (whenever the app is open). Nothing is ever erased: deleting only hides a thing,
// and it can be brought back (restore).
const SYNC_PARTS = 32;
const syncPart = id => { let h = 0; for (const ch of String(id)) h = (h*31 + ch.charCodeAt(0)) >>> 0; return h % SYNC_PARTS; };
const SECS = [
  {key:'plan', name:'Day Plan', re:/^(day ?plan|plan|schedule|agenda|calendar)$/},
  {key:'work', name:'Work Must Do', re:/^(work|work must( do)?|work urgent)$/},
  {key:'wshould', name:'Work Should Do', re:/^work should( do)?$/},
  {key:'wwant', name:'Work Want to Do', re:/^work want( to do)?$/},
  {key:'must', name:'Personal Must Do', re:/^((personal )?must( do)?|personal|to ?do|todo|reminders?|tasks?)$/},
  {key:'should', name:'Personal Should Do', re:/^(personal )?should( do)?$/},
  {key:'want', name:'Personal Want to Do', re:/^(personal )?want( to do)?$/},
];
const secName = k => SECS.find(s=>s.key===k)?.name || k;
const WDAYS = ['sunday','monday','tuesday','wednesday','thursday','friday','saturday'];
const norm = s => String(s||'').toLowerCase().replace(/[’']/g,"'").replace(/^(my|the)\s+/,'').replace(/\s+(list|section|project)$/,'').replace(/\s+/g,' ').trim();
const short = id => String(id).replace(/-/g,'').slice(0,8);
const fail = m => { const e = new Error(m); e.user = true; throw e; };

function addDaysStr(s, n){ const d = new Date(s+'T12:00:00Z'); d.setUTCDate(d.getUTCDate()+n); return d.toISOString().slice(0,10); }
function dayLabel(ctx, d){
  if (!d) return ''; if (d===ctx.today) return 'Today'; if (d===addDaysStr(ctx.today,1)) return 'Tomorrow'; if (d===addDaysStr(ctx.today,-1)) return 'Yesterday';
  return new Date(d+'T12:00:00Z').toLocaleDateString('en-CA',{weekday:'short', month:'short', day:'numeric', timeZone:'UTC'});
}
function resolveDate(ctx, w){
  w = String(w||'').trim().toLowerCase();
  if (!w || w==='today') return ctx.today;
  if (w==='tomorrow') return addDaysStr(ctx.today,1);
  if (w==='yesterday') return addDaysStr(ctx.today,-1);
  if (/^\d{4}-\d{2}-\d{2}$/.test(w)) return w;
  let m = /^in (\d+) days?$/.exec(w); if (m) return addDaysStr(ctx.today, +m[1]);
  m = /^(next|this|on)?\s*([a-z]+)$/.exec(w);
  if (m){ const i = WDAYS.findIndex(d=>m[2].length>=3 && d.startsWith(m[2].slice(0,3)));
    if (i>=0){ const dow = new Date(ctx.today+'T12:00:00Z').getUTCDay(); let k = (i-dow+7)%7; if (m[1]==='next' && k===0) k = 7; return addDaysStr(ctx.today, k); } }
  const p = Date.parse(w + (/\d{4}/.test(w) ? '' : ' ' + ctx.today.slice(0,4)));
  if (!isNaN(p)){ const d = new Date(p); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; }
  fail(`I couldn't read the date "${w}". Use YYYY-MM-DD, today, tomorrow or a weekday.`);
}
// Times: "9:00 AM - Call", "9am call", "14:30 Review"; without am/pm, 1-6 is afternoon (same as the app)
function parseTime(t){
  const m = /^\s*(\d{1,2})(?::(\d{2}))?\s*(a\.?m?\.?|p\.?m?\.?)?(?=\s|$|[-–—,:])\s*[-–—:,]?\s*(.*)$/i.exec(t||'');
  if (!m || (!m[2] && !m[3])) return null;
  let h = +m[1], mi = m[2] ? +m[2] : 0; if (h>23 || mi>59) return null;
  const ap = m[3] && m[3][0].toLowerCase();
  if (ap==='p' && h<12) h += 12; else if (ap==='a' && h===12) h = 0; else if (!ap && h>=1 && h<=6) h += 12;
  return {mins:h*60+mi, rest:m[4]};
}
const clock = mins => { const h = Math.floor(mins/60), m = mins%60; return `${(h%12)||12}:${String(m).padStart(2,'0')} ${h<12?'AM':'PM'}`; };
const capWords = t => String(t||'').replace(/(^|[\s(\/"])(\p{Ll})(?=\p{Ll}*(?:[\s)\/",.!?:;-]|$))/gu, (_,pre,ch)=>pre+ch.toUpperCase());
function tidyTitle(title, container){
  title = String(title||'').trim();
  if (/^day:[^:]+:plan$/.test(container)) title = capWords(title.replace(/\s+[-–—]\s+/g,' - '));
  const t = parseTime(title); return t ? `${clock(t.mins)}${t.rest ? ' - '+t.rest : ''}` : title;
}

async function loadShared(env, pre='sync:'){
  const idx = JSON.parse(await env.INBOX.get(pre+'index') || '{}');
  const items = new Map(), lists = new Map();
  await Promise.all(Object.keys(idx).map(async b => { const raw = await env.INBOX.get(pre+'b'+b); if (!raw) return; const j = JSON.parse(raw);
    for (const x of Object.values(j.i||{})) items.set(x.id, x); for (const x of Object.values(j.l||{})) lists.set(x.id, x); }));
  return {env, items, lists, touched:new Map(), today: localDate(env.TZ, 0), any: Object.keys(idx).length>0};
}
const touch = (ctx, rec, kind) => { ctx.touched.set(rec.id, {rec, kind}); (kind==='items' ? ctx.items : ctx.lists).set(rec.id, rec); };
async function saveShared(ctx){
  if (!ctx.touched.size) return;
  const now = Date.now(), byPart = new Map();
  for (const {rec, kind} of ctx.touched.values()){ const b = syncPart(rec.id); if (!byPart.has(b)) byPart.set(b, []); byPart.get(b).push({rec, kind}); }
  for (const [b, recs] of byPart){
    const bucket = JSON.parse(await ctx.env.INBOX.get('sync:b'+b) || '{"i":{},"l":{},"s":0}');
    for (const {rec, kind} of recs){ delete rec.ph; delete rec.base; rec.updatedAt = now; rec._s = now; bucket[kind==='items'?'i':'l'][rec.id] = rec; }
    bucket.s = now; await ctx.env.INBOX.put('sync:b'+b, JSON.stringify(bucket));
  }
  const idx = JSON.parse(await ctx.env.INBOX.get('sync:index') || '{}'); for (const b of byPart.keys()) idx[b] = now;
  await ctx.env.INBOX.put('sync:index', JSON.stringify(idx));
  ctx.touched.clear();
}

const liveItems = ctx => [...ctx.items.values()].filter(i => !i.deleted && !i.wiped);
const stdLists = ctx => [...ctx.lists.values()].filter(l => !l.deleted && !l.kind).sort((a,b)=>(a.order||0)-(b.order||0));
const groups = ctx => [...ctx.lists.values()].filter(l => !l.deleted && l.kind==='group').sort((a,b)=>(a.name==='From Paperless')-(b.name==='From Paperless') || (a.order||0)-(b.order||0));
const projects = ctx => [...ctx.lists.values()].filter(l => !l.deleted && l.kind==='daysec').sort((a,b)=>(a.order||0)-(b.order||0)); // same on every day (update 86)
const inC = (ctx, c, done=false) => liveItems(ctx).filter(i => i.container===c && !!i.done===done).sort((a,b) => done ? (b.doneAt||0)-(a.doneAt||0) : (a.order||0)-(b.order||0));

function where(ctx, c){
  if (c==='unfiled') return 'Not Yet Filed';
  const p = c.split(':');
  if (p[0]==='day') return `${secName(p[2])} · ${dayLabel(ctx,p[1])} (${p[1]})`;
  if (p[0]==='sec'){ const d = ctx.lists.get(p[1]); return d ? `Project "${d.name}"` : 'a deleted project'; }
  if (p[0]==='mtg'){ const m = ctx.lists.get(p[1]), x = m && ctx.lists.get(m.personId); return `${x ? x.name : 'Someone'} · Meeting ${m ? m.date : ''}`; }
  if (p[0]==='person'){ const x = ctx.lists.get(p[1]); return `${x ? x.name : 'A removed person'} · ${PARTS.find(q=>q.key===p[2])?.name || p[2]}`; }
  if (p[0]==='other'){ const x = ctx.lists.get(p[1]); return `${x ? x.name : 'A removed person'} (People · Other)`; }
  const l = ctx.lists.get(p[1]); if (!l) return 'a missing list';
  const g = l.groupId && ctx.lists.get(l.groupId); return `List "${l.name}"${g && !g.deleted ? ` (in ${g.name})` : ''}`;
}
function line(ctx, it, showWhere){
  if (it.divider) return `  —— ${it.title} ——  #${short(it.id)}`;
  let s = `- ${it.done ? '[done] ' : ''}${it.title}  #${short(it.id)}`;
  const tags = [];
  if (showWhere) tags.push(where(ctx, it.container));
  if (it.forDay) tags.push(`for ${dayLabel(ctx, it.forDay)}`);
  if (it.calKey) tags.push('from a calendar');
  if (it.linkOf) tags.push('linked copy');
  if (it.photos?.length) tags.push(`${it.photos.length} photo(s)`);
  if (it.links?.length) tags.push(it.links.map(l=>l.label||l.url).join(', '));
  if (tags.length) s += `  (${tags.join('; ')})`;
  if (it.notes) s += '\n    ' + String(it.notes).split(/\r?\n/).filter(Boolean).join('\n    ');
  return s;
}

function findItems(ctx, ids){
  ids = (Array.isArray(ids) ? ids : [ids]).map(x => String(x||'').replace(/^#/,'').trim()).filter(Boolean);
  if (!ids.length) fail('Give the id(s) of the activities, as shown after # when they are listed.');
  const all = [...ctx.items.values()];
  return ids.map(q => { const k = q.replace(/-/g,'').toLowerCase();
    const hits = all.filter(i => i.id===q || i.id.replace(/-/g,'').toLowerCase().startsWith(k));
    if (!hits.length) fail(`No activity has the id #${q}. List them again to get current ids.`);
    if (hits.length>1) fail(`#${q} matches more than one activity; use more of the id.`);
    return hits[0]; });
}
function pick(arr, name, what, show){
  const q = norm(name); if (!q) fail(`Say which ${what}.`);
  let hit = arr.filter(x => norm(x.name)===q);
  if (!hit.length) hit = arr.filter(x => norm(x.name).includes(q) || (q.length>3 && q.includes(norm(x.name))));
  if (hit.length===1) return hit[0];
  if (!hit.length) fail(`There's no ${what} called "${name}". ${show ? show() : ''}`);
  if (new Set(hit.map(x=>x.name)).size===1) return hit[0];
  fail(`"${name}" matches several ${what}s: ${hit.slice(0,12).map(x=>x.name).join(', ')}. Which one?`);
}
// People: each has Connect to Discuss and Follow-up; not tied to a day (stays until done).
const PARTS = [{key:'connect', name:'Connect to Discuss', re:/^(connect|discuss|connect to discuss|to discuss|agenda)$/}, {key:'follow', name:'Follow-up', re:/^(follow ?-?up|follow|followup|follow-ups?)$/}];
const peopleOf = ctx => [...ctx.lists.values()].filter(l => !l.deleted && l.kind==='person').sort((a,b)=>(a.order||0)-(b.order||0));
// Other people (update 114): each has one plain list of activities, no parts.
const othersOf = ctx => [...ctx.lists.values()].filter(l => !l.deleted && l.kind==='other').sort((a,b)=>(a.order||0)-(b.order||0));
const allPeople = ctx => [...peopleOf(ctx), ...othersOf(ctx)];
const findPerson = (ctx, name) => pick(allPeople(ctx), name, 'person', () => `People: ${allPeople(ctx).map(x=>x.name).join(', ')}.`);
const partKey = w => { const q = norm(w||'connect'); const x = PARTS.find(p => p.re.test(q) || norm(p.name)===q); if (!x) fail('part must be Connect to Discuss or Follow-up.'); return x.key; };
const findList = (ctx, name) => pick(stdLists(ctx), name, 'list', () => `Lists include: ${stdLists(ctx).slice(0,40).map(l=>l.name).join(', ')}.`);
const findGroup = (ctx, name) => pick(groups(ctx), name, 'list section', () => `Sections: ${groups(ctx).map(g=>g.name).join(', ')}.`);
// Projects show on every day (they don't belong to a day).
function findProject(ctx, name){
  const all = projects(ctx); return pick(all, name, 'project', () => `Projects: ${all.map(x=>x.name).join(', ') || 'none'}.`);
}
function secKey(word){ const q = norm(word).replace(/ to do$/,' want to do'); const s = SECS.find(x => x.key===q || x.re.test(norm(word)) || norm(x.name)===norm(word)); if (!s) fail(`"${word}" isn't a day section. Use one of: ${SECS.map(x=>x.name).join(', ')}.`); return s.key; }

// Where something goes: a day section, a project, a list, or Not Yet Filed
function destination(ctx, a){
  const n = [a.list, a.project, a.not_yet_filed, a.person].filter(Boolean).length;
  if (n>1) fail('Choose only one place: a list, a project, a person, or Not Yet Filed (with a date and section for a day).');
  if (a.person){ const x = findPerson(ctx, a.person); if (x.kind==='other') return {c:'other:'+x.id}; return {c:`person:${x.id}:${partKey(a.part)}`}; }
  if (a.not_yet_filed) return {c:'unfiled', forDay: a.date ? resolveDate(ctx, a.date) : null};
  if (a.project){ const p = findProject(ctx, a.project); return {c:'sec:'+p.id}; }
  if (a.list){
    const q = norm(a.list);
    if (/^not yet filed|unfiled|inbox$/.test(q)) return {c:'unfiled', forDay: a.date ? resolveDate(ctx, a.date) : null};
    if (SECS.some(s=>s.re.test(q) || norm(s.name)===q)) return {c:`day:${resolveDate(ctx, a.date)}:${secKey(a.list)}`};
    const proj = projects(ctx).find(p => norm(p.name)===q); if (proj && !stdLists(ctx).some(l=>norm(l.name)===q)) return {c:'sec:'+findProject(ctx, proj.name).id};
    const l = findList(ctx, a.list); if (l.mirror) fail(`"${l.name}" is a read-only copy of AnyList; change it in AnyList.`);
    return {c:'list:'+l.id};
  }
  return {c:`day:${resolveDate(ctx, a.date)}:${a.section ? secKey(a.section) : 'must'}`};
}
// Put an activity at the end of a place (timed Day Plan activities go in time order), renumbering as needed.
function place(ctx, it, c, atEnd){
  const others = inC(ctx, c).filter(x => x.id!==it.id);
  let k = others.length; const t = !atEnd && parseTime(it.title);
  if (t){ let last = -1; k = -1;
    for (let j=0;j<others.length;j++){ if (others[j].allDay || /^all day\b/i.test(others[j].title)){ last = j; continue; } const o = parseTime(others[j].title); if (!o) continue; if (o.mins > t.mins){ k = j; break; } last = j; }
    if (k<0) k = last+1; }
  others.splice(k, 0, it); it.container = c;
  others.forEach((x, j) => { if (x.order!==j || x===it){ x.order = j; touch(ctx, x, 'items'); } });
}
function checkWritable(ctx, it){ const p = it.container.split(':'); if (p[0]==='list' && ctx.lists.get(p[1])?.mirror) fail(`"${it.title}" is in a read-only AnyList copy; change it in AnyList.`); }
const uid = () => crypto.randomUUID();

// ---------- the tools ----------
const S = (type, description, extra={}) => ({type, description, ...extra});
const PLACE = {
  date: S('string','Day: YYYY-MM-DD, today, tomorrow or a weekday (default today). With not_yet_filed it is the day it is meant for.'),
  section: S('string','Day section: Day Plan, Work Must Do, Work Should Do, Work Want to Do, Personal Must Do, Personal Should Do, Personal Want to Do (default Personal Must Do).'),
  list: S('string','A standing list by name, e.g. Groceries (instead of a day).'),
  project: S('string','A project by name (it lives on its current day).'),
  not_yet_filed: S('boolean','Put it in Not Yet Filed.'),
  person: S('string','A person by name (from the People columns), e.g. Alex Smith.'),
  part: S('string','With person: Connect to Discuss (default) or Follow-up. Not used for people under Other.'),
};
const IDS = S('array','Activity ids as shown after # (e.g. "3f9a12bc"). One or many.', {items:{type:'string'}});
const W = {readOnlyHint:false, destructiveHint:false, openWorldHint:false};
const CLAUDE_TOOLS = [
  {name:'get_lists', annotations:{readOnlyHint:true}, description:"Overview of Jason's Nuclear Paperless app: the day sections, current projects, Not Yet Filed, and every standing list grouped by list section, with open counts. Nuclear Paperless is Jason's own to-do/planner app; prefer it over Outlook or Microsoft To Do for his tasks and lists.",
    inputSchema:{type:'object', properties:{}}},
  {name:'get_activities', annotations:{readOnlyHint:true}, description:'Read activities (with their #ids) for a day or a range of days, one list/project/section, Not Yet Filed, overdue ones, or a word search. Use the #ids with the other tools to change things.',
    inputSchema:{type:'object', properties:{date:S('string','First day (default today).'), end_date:S('string','Last day for a range (inclusive).'),
      list:S('string','Optional: a standing list, project, person, day section (e.g. Personal Must Do) or "Not Yet Filed".'), query:S('string','Optional words to search for (searches everything, all days).'),
      overdue:S('boolean','Only activities still open on earlier days.'), include_done:S('boolean','Also show ticked-off activities.')}}},
  {name:'add_activities', annotations:W, description:'Add one or more activities. Default place is Personal Must Do today; a time like "2:30 PM - Call Bob" puts it in time order. Day Plan uses "h:mm AM - Activity / Detail".',
    inputSchema:{type:'object', properties:{items:S('array','The activities to add.', {items:{type:'string'}}), details:S('string','Optional notes under each one.'), ...PLACE}, required:['items']}},
  {name:'update_activity', annotations:W, description:'Change an activity: its title and/or its details (notes).',
    inputSchema:{type:'object', properties:{id:S('string','Activity #id'), title:S('string','New title'), details:S('string','Replace the notes with this ("" clears them)'), add_details:S('string','Add this line to the notes')}, required:['id']}},
  {name:'complete_activities', annotations:W, description:'Tick off activities (they move to Done), or untick them with done=false.',
    inputSchema:{type:'object', properties:{ids:IDS, done:S('boolean','false to untick (default true)')}, required:['ids']}},
  {name:'delete_activities', annotations:{...W, destructiveHint:true}, description:'Delete activities (they are hidden, not erased). restore=true brings deleted ones back.',
    inputSchema:{type:'object', properties:{ids:IDS, restore:S('boolean','Bring back deleted activities')}, required:['ids']}},
  {name:'move_activities', annotations:W, description:'Move (or copy) activities to another day and section, a project, a standing list, or Not Yet Filed. Copies stay linked: ticking one ticks the other.',
    inputSchema:{type:'object', properties:{ids:IDS, ...PLACE, copy:S('boolean','Copy instead of move'), position:S('number','Optional place in the new spot, 1 = top')}, required:['ids']}},
  {name:'create_list', annotations:W, description:'Create a standing list, optionally inside a list section.',
    inputSchema:{type:'object', properties:{name:S('string','List name'), section:S('string','List section to put it in (e.g. My lists)'), items:S('array','Optional starting items', {items:{type:'string'}})}, required:['name']}},
  {name:'update_list', annotations:W, description:'Rename a standing list, move it into another list section, and/or change its position in that section.',
    inputSchema:{type:'object', properties:{list:S('string','The list'), new_name:S('string','New name'), section:S('string','Move it into this list section'), position:S('number','1 = top of its section')}, required:['list']}},
  {name:'delete_list', annotations:{...W, destructiveHint:true}, description:'Delete a standing list (hidden, not erased; restore=true brings it back).',
    inputSchema:{type:'object', properties:{list:S('string','The list'), restore:S('boolean','Bring back a deleted list')}, required:['list']}},
  {name:'manage_list_section', annotations:W, description:'Create, rename, reorder or delete a list section (the headings that group standing lists, like My lists). Deleting moves its lists out to no section.',
    inputSchema:{type:'object', properties:{action:S('string','create, rename, move or delete', {enum:['create','rename','move','delete']}), section:S('string','The section (or new name for create)'), new_name:S('string','For rename'), position:S('number','For move: 1 = top')}, required:['action','section']}},
  {name:'manage_project', annotations:W, description:'Create, rename, reorder or delete a project. Projects show the same on every day until deleted.',
    inputSchema:{type:'object', properties:{action:S('string','create, rename, move (reorder) or delete', {enum:['create','rename','move','delete']}), project:S('string','Project name'), new_name:S('string','For rename'), position:S('number','For move: new position, 1 = top')}, required:['action','project']}},
  {name:'get_habits', annotations:{readOnlyHint:true}, description:"Jason's daily habits (e.g. Water Target, Logged Food, No Booze): done, missed or not updated for each day of a week, plus the month so far. Use it for questions about how the habits are going.",
    inputSchema:{type:'object', properties:{date:S('string','Any day in the week and month to show (default today).')}}},
  {name:'mark_habits', annotations:W, description:'Mark one or more daily habits done or missed for a day (or clear the answer). Only mark what Jason actually said; ask if it is unclear whether a habit was done. Habits are added and edited in the app.',
    inputSchema:{type:'object', properties:{habits:S('array','Habit names, e.g. ["Water Target"]', {items:{type:'string'}}), status:S('string','done, missed or clear', {enum:['done','missed','clear']}), date:S('string','YYYY-MM-DD, today, yesterday or a weekday that has just passed (default today). Not a future day.')}, required:['habits','status']}},
];

const T = {};
// ---- Habits (app update 161): a record of kind 'habit' each, and one small 'hlog:<habit>:<day>' record per answer (v: 1 done, 0 missed, null cleared) ----
// The app makes the first three by itself on every device without sending them here, so they are filled in the same way.
const HABIT_SEED = [['water','Water Target','droplet'], ['food','Logged Food','utensils'], ['booze','No Booze','wine-off']];
function habitsOf(ctx){
  const at = 1798700000000;
  HABIT_SEED.forEach(([id,name,icon], k) => { const x = {id:'habit-seed-'+id, kind:'habit', name, icon, goal:7, from:'2027-01-01', order:k, createdAt:at, updatedAt:at}; if (!ctx.lists.has(x.id)) ctx.lists.set(x.id, x); });
  return [...ctx.lists.values()].filter(l => !l.deleted && l.kind==='habit').sort((a,b)=>(a.order||0)-(b.order||0));
}
const habitMark = (ctx, x, d) => ctx.lists.get(`hlog:${x.id}:${d}`)?.v ?? null;
function habitDate(ctx, w){ // a weekday means the one that has just passed
  const q = String(w||'').trim().toLowerCase().replace(/^(last|on|this)\s+/,''), i = q.length>=3 ? WDAYS.findIndex(d => d.startsWith(q.slice(0,3)) && /^[a-z]+$/.test(q)) : -1;
  if (i>=0){ const dow = new Date(ctx.today+'T12:00:00Z').getUTCDay(); return addDaysStr(ctx.today, -((dow-i+7)%7)); }
  return resolveDate(ctx, w);
}
T.get_habits = (ctx, a) => {
  const hs = habitsOf(ctx), d = habitDate(ctx, a.date), t = ctx.today; if (!hs.length) return 'There are no habits yet. Jason adds them on the Habits page in the app.';
  const mon = addDaysStr(d, -((new Date(d+'T12:00:00Z').getUTCDay()+6)%7)), word = v => v===1 ? 'done' : v===0 ? 'missed' : v===2 ? 'planned night out (neither done nor missed)' : 'not updated';
  const out = [`Week of ${mon}:`];
  for (const x of hs){ const g = Math.min(7, Math.max(1, +x.goal||7)), days = [0,1,2,3,4,5,6].map(k=>addDaysStr(mon,k)).filter(k=>k<=t);
    const logs = [...ctx.lists.values()].filter(r => r.kind==='hlog' && r.habitId===x.id && r.v!=null), m = d.slice(0,7), inM = logs.filter(r=>r.date.startsWith(m));
    const first = [x.from || t, ...logs.map(r=>r.date)].sort()[0];
    const target = x.target ?? (x.id==='habit-seed-water' ? '10 cups' : '');
    out.push(`${x.name} (goal: ${target ? target + ', ' : ''}${g===7 ? 'every day' : g + ' days a week'}): ${days.map(k=>`${new Date(k+'T12:00:00Z').toLocaleDateString('en-CA',{weekday:'short', timeZone:'UTC'})} ${k<first ? 'not tracked yet' : word(habitMark(ctx,x,k))}`).join(', ') || 'nothing yet'}. ${days.filter(k=>habitMark(ctx,x,k)===1).length} of ${g} this week. Month ${m}: ${inM.filter(r=>r.v===1).length} done, ${inM.filter(r=>r.v===0).length} missed.`); }
  return out.join('\n');
};
T.mark_habits = (ctx, a) => {
  const hs = habitsOf(ctx), d = habitDate(ctx, a.date), names = (Array.isArray(a.habits) ? a.habits : [a.habits]).filter(Boolean), list = hs.map(x=>x.name).join(', ') || 'none yet';
  const v = {done:1, missed:0, clear:null}[String(a.status||'').toLowerCase()]; if (v===undefined) fail('status must be done, missed or clear.');
  if (!names.length) fail(`Say which habits. They are: ${list}.`);
  if (d > ctx.today) fail('That day has not happened yet, so its habits cannot be marked.');
  const picked = names.map(n => { const q = norm(n), same = hs.filter(x=>norm(x.name)===q), near = same.length ? same : hs.filter(x=>norm(x.name).includes(q) || q.includes(norm(x.name)));
    if (near.length!==1) fail(near.length ? `"${n}" could be ${near.map(x=>x.name).join(' or ')}. Which one?` : `There is no habit called "${n}". The habits are: ${list}.`); return near[0]; });
  for (const x of new Set(picked)){ const id = `hlog:${x.id}:${d}`, r = ctx.lists.get(id) || {id, kind:'hlog', habitId:x.id, date:d, createdAt:Date.now()}; r.v = v; delete r.why; delete r.small; touch(ctx, r, 'lists'); }
  return `${dayLabel(ctx, d)}: ${[...new Set(picked)].map(x=>x.name).join(', ')} ${v===1 ? 'marked done' : v===0 ? 'marked missed' : 'cleared'}.`;
};
T.get_lists = ctx => {
  const out = ['Day sections (every day has these): ' + SECS.map(s=>s.name).join(', ') + '.'];
  const t = ctx.today, cnt = c => inC(ctx, c).length;
  const today = SECS.map(s => `${s.name} ${cnt(`day:${t}:${s.key}`)}`).join(', '); out.push(`Open today: ${today}.`);
  const pr = projects(ctx);
  out.push(pr.length ? 'Projects (same on every day): ' + pr.map(p => `${p.name} (${cnt('sec:'+p.id)} open)`).join(', ') + '.' : 'Projects: none.');
  out.push(`Not Yet Filed: ${cnt('unfiled')} open.`);
  const pp = peopleOf(ctx); if (pp.length) out.push('People (each has Connect to Discuss and Follow-up; use person + part): ' + pp.map(x => `${x.name} (${PARTS.map(q=>cnt(`person:${x.id}:${q.key}`)).join('/')} open)`).join(', ') + '.');
  const op = othersOf(ctx); if (op.length) out.push('Other people (one list each; use person, no part): ' + op.map(x => `${x.name} (${cnt('other:'+x.id)} open)`).join(', ') + '.');
  const gs = groups(ctx), ls = stdLists(ctx);
  for (const g of [...gs, {id:null, name:'Not in a section'}]){
    const mine = ls.filter(l => g.id ? l.groupId===g.id : !gs.some(x=>x.id===l.groupId)); if (!mine.length && !g.id) continue;
    out.push('', `${g.name}${g.id ? ' (list section)' : ''}:`);
    out.push(...(mine.length ? mine.map(l => `- ${l.name}: ${cnt('list:'+l.id)} open${l.mirror ? ' (read-only AnyList copy)' : ''}`) : ['  (empty)']));
  }
  return out.join('\n');
};
T.get_activities = (ctx, a) => {
  const done = !!a.include_done, show = arr => arr.flatMap(it => [line(ctx, it, true)]);
  if (a.query){
    const words = norm(a.query).split(' ').filter(Boolean);
    const hits = liveItems(ctx).filter(i => (done || !i.done) && words.every(w => `${i.title} ${i.notes||''}`.toLowerCase().includes(w)))
      .sort((x,y)=>String(x.container).localeCompare(String(y.container)) || (x.order||0)-(y.order||0)).slice(0,150);
    return hits.length ? `${hits.length} found:\n` + show(hits).join('\n') : 'Nothing matches.';
  }
  if (a.overdue){
    const hits = liveItems(ctx).filter(i => !i.done && !i.divider && /^day:/.test(i.container) && i.container.split(':')[1] < ctx.today && !(i.container.endsWith(':plan')))
      .sort((x,y)=>x.container.localeCompare(y.container));
    return hits.length ? `${hits.length} overdue:\n` + show(hits).join('\n') : 'Nothing is overdue.';
  }
  const block = c => { const o = inC(ctx, c), d = done ? inC(ctx, c, true) : []; return [...o, ...d].map(it => line(ctx, it)); };
  if (a.list && !SECS.some(s=>s.re.test(norm(a.list)) || norm(s.name)===norm(a.list)) && allPeople(ctx).some(x => norm(x.name)===norm(a.list) || norm(x.name).includes(norm(a.list)))){
    const x = findPerson(ctx, a.list); if (x.kind==='other'){ const rows = block('other:'+x.id); return `${x.name}:${rows.length ? '\n' + rows.join('\n') : ' nothing here.'}`; }
    return PARTS.map(q => { const rows = block(`person:${x.id}:${q.key}`); return `${x.name} · ${q.name}:${rows.length ? '\n' + rows.join('\n') : ' nothing here.'}`; }).join('\n\n');
  }
  if (a.list){
    const dst = destination(ctx, {list:a.list, date:a.date});
    if (dst.c.startsWith('day:') && a.end_date){ /* a section over several days: fall through below */ }
    else { const rows = block(dst.c); return `${where(ctx, dst.c)}: ${rows.length ? '\n' + rows.join('\n') : 'nothing here.'}`; }
  }
  const from = resolveDate(ctx, a.date), to = a.end_date ? resolveDate(ctx, a.end_date) : from, out = [];
  const only = a.list ? secKey(a.list) : null;
  for (let d = from, n = 0; d <= to && n < 62; d = addDaysStr(d,1), n++){
    const parts = [];
    for (const s of SECS){ if (only && s.key!==only) continue; const rows = block(`day:${d}:${s.key}`); if (rows.length) parts.push(`${s.name}:`, ...rows); }
    out.push(`## ${dayLabel(ctx,d)} (${d})`, ...(parts.length ? parts : ['Nothing open.']), '');
  }
  if (!only){ const pr = projects(ctx); if (pr.length){ out.push('Projects (same on every day):'); for (const p of pr){ const rows = block('sec:'+p.id); out.push(`Project "${p.name}":`, ...(rows.length ? rows : ['  (empty)'])); } out.push(''); } }
  if (!only && from<=ctx.today && to>=ctx.today){ const nyf = inC(ctx,'unfiled'); if (nyf.length) out.push('Not Yet Filed:', ...nyf.map(it=>line(ctx,it))); }
  return out.join('\n').trim();
};
T.add_activities = (ctx, a) => {
  const texts = (Array.isArray(a.items) ? a.items : [a.items]).map(x=>String(x||'').trim()).filter(Boolean);
  if (!texts.length) fail('Say what to add.');
  const dst = destination(ctx, a), made = [];
  for (const text of texts){
    const it = {id:uid(), container:dst.c, title:tidyTitle(text, dst.c), notes:a.details||'', photos:[], links:[], order:0, done:false, doneAt:null, createdAt:Date.now(), from:'Claude', ...(dst.forDay?{forDay:dst.forDay}:{})};
    place(ctx, it, dst.c); made.push(it);
  }
  return `Added to ${where(ctx, dst.c)}:\n` + made.map(it => line(ctx, it)).join('\n');
};
T.update_activity = (ctx, a) => {
  const [it] = findItems(ctx, a.id); checkWritable(ctx, it);
  if (a.title==null && a.details==null && !a.add_details) fail('Say what to change: title, details or add_details.');
  if (a.title!=null){ if (!String(a.title).trim()) fail('The title cannot be empty.'); it.title = tidyTitle(a.title, it.container); }
  if (a.details!=null) it.notes = String(a.details);
  if (a.add_details) it.notes = [it.notes, String(a.add_details)].filter(Boolean).join('\n');
  if (it.calKey) it.userEdited = true; // the calendar won't overwrite your change
  if (it.repId) it.edited = true;
  touch(ctx, it, 'items'); return 'Changed:\n' + line(ctx, it, true);
};
T.complete_activities = (ctx, a) => {
  const its = findItems(ctx, a.ids), done = a.done !== false, out = [];
  for (const it of its){ checkWritable(ctx, it); if (it.deleted) fail(`#${short(it.id)} is deleted; restore it first.`);
    const group = [it, ...liveItems(ctx).filter(x => x.id!==it.id && ((it.linkOf && (x.id===it.linkOf || x.linkOf===it.linkOf)) || x.linkOf===it.id))]; // linked copies tick together
    for (const x of group){ if (!!x.done===done) continue; x.done = done;
      if (done){ x.doneAt = Date.now(); } else { x.doneAt = null; if (x.autoDone){ x.keepOpen = true; x.autoDone = false; } x.order = inC(ctx, x.container).length; }
      touch(ctx, x, 'items'); }
    out.push(line(ctx, it, true)); }
  return `${done ? 'Ticked off' : 'Unticked'}:\n` + out.join('\n');
};
T.delete_activities = (ctx, a) => {
  const its = findItems(ctx, a.ids), restore = !!a.restore;
  for (const it of its){ checkWritable(ctx, it); it.deleted = !restore; if (restore) delete it.wiped; touch(ctx, it, 'items'); }
  return `${restore ? 'Brought back' : 'Deleted (can be brought back with restore)'}:\n` + its.map(it => `- ${it.title}  #${short(it.id)}  (${where(ctx, it.container)})`).join('\n');
};
T.move_activities = (ctx, a) => {
  const its = findItems(ctx, a.ids), dst = destination(ctx, a), out = [];
  for (const it of its){ checkWritable(ctx, it); if (it.deleted) fail(`#${short(it.id)} is deleted; restore it first.`); }
  let pos = a.position ? Math.max(0, Math.floor(a.position)-1) : null;
  for (const it of its){
    let x = it;
    if (a.copy){ x = {id:uid(), container:dst.c, title:it.title, notes:it.notes||'', photos:[...(it.photos||[])], links:(it.links||[]).map(l=>({...l})), order:0, done:false, doneAt:null, createdAt:Date.now(), linkOf: it.linkOf || it.id}; }
    else if (x.container===dst.c && pos==null){ out.push(`- ${x.title} was already there`); continue; }
    if (dst.forDay) x.forDay = dst.forDay; else delete x.forDay;
    if (x.calKey && x.container.split(':')[1] !== dst.c.split(':')[1]) x.userEdited = true;
    const from = x.container;
    if (pos!=null){ const others = inC(ctx, dst.c).filter(o => o.id!==x.id); others.splice(Math.min(pos, others.length), 0, x); x.container = dst.c; others.forEach((o,j)=>{ if (o.order!==j || o===x){ o.order = j; touch(ctx, o, 'items'); } }); pos++; }
    else place(ctx, x, dst.c, !parseTime(x.title));
    if (!a.copy && from!==dst.c) inC(ctx, from).forEach((o,j)=>{ if (o.order!==j){ o.order = j; touch(ctx, o, 'items'); } });
    out.push(line(ctx, x));
  }
  return `${a.copy ? 'Copied' : 'Moved'} to ${where(ctx, dst.c)}:\n` + out.join('\n');
};
const reorder = (ctx, arr, rec, position) => { const rest = arr.filter(x => x.id!==rec.id); rest.splice(position==null ? rest.length : Math.max(0, Math.min(rest.length, Math.floor(position)-1)), 0, rec); rest.forEach((x,j)=>{ if (x.order!==j || x===rec){ x.order = j; touch(ctx, x, 'lists'); } }); };
T.create_list = (ctx, a) => {
  const name = String(a.name||'').trim(); if (!name) fail('Give the list a name.');
  if (stdLists(ctx).some(l => norm(l.name)===norm(name))) fail(`There's already a list called "${name}".`);
  const g = a.section ? findGroup(ctx, a.section) : null;
  const l = {id:uid(), name, icon:'list', order:0, createdAt:Date.now(), ...(g?{groupId:g.id}:{})};
  reorder(ctx, stdLists(ctx).filter(x => (x.groupId||null)===(l.groupId||null)), l, null);
  const texts = (a.items||[]).map(x=>String(x||'').trim()).filter(Boolean);
  texts.forEach((t,k) => touch(ctx, {id:uid(), container:'list:'+l.id, title:t, notes:'', photos:[], links:[], order:k, done:false, doneAt:null, createdAt:Date.now(), from:'Claude'}, 'items'));
  return `Created the list "${name}"${g ? ` in ${g.name}` : ''}${texts.length ? ` with ${texts.length} item(s)` : ''}.`;
};
T.update_list = (ctx, a) => {
  const l = findList(ctx, a.list), said = [];
  if (a.new_name){ const n = String(a.new_name).trim(); if (!n) fail('The new name is empty.'); said.push(`renamed "${l.name}" to "${n}"`); l.name = n; touch(ctx, l, 'lists'); }
  if (a.section){ const g = findGroup(ctx, a.section); l.groupId = g.id; reorder(ctx, stdLists(ctx).filter(x => x.groupId===g.id), l, a.position); said.push(`moved it into ${g.name}`); }
  else if (a.position){ reorder(ctx, stdLists(ctx).filter(x => (x.groupId||null)===(l.groupId||null)), l, a.position); said.push(`moved it to position ${a.position}`); }
  if (!said.length) fail('Say what to change: new_name, section or position.');
  return `Done: ${said.join(', ')}.`;
};
T.delete_list = (ctx, a) => {
  if (a.restore){ const l = pick([...ctx.lists.values()].filter(x=>x.deleted && !x.kind), a.list, 'deleted list'); l.deleted = false; touch(ctx, l, 'lists'); return `Brought back "${l.name}".`; }
  const l = findList(ctx, a.list); if (l.mirror) fail(`"${l.name}" is the AnyList copy; turn it off in the app's settings instead.`);
  l.deleted = true; touch(ctx, l, 'lists'); return `Deleted the list "${l.name}" (${inC(ctx,'list:'+l.id).length} open items). It can be brought back with restore.`;
};
T.manage_list_section = (ctx, a) => {
  const act = String(a.action||'').toLowerCase();
  if (act==='create'){ const name = String(a.section||'').trim(); if (!name) fail('Give the section a name.');
    if (groups(ctx).some(g => norm(g.name)===norm(name))) fail(`There's already a section called "${name}".`);
    const g = {id:uid(), kind:'group', name, order:0, createdAt:Date.now()};
    const gs = groups(ctx), fp = gs.findIndex(x=>x.name==='From Paperless'); gs.splice(fp<0 ? gs.length : fp, 0, g); gs.forEach((x,j)=>{ if (x.order!==j || x===g){ x.order = j; touch(ctx, x, 'lists'); } });
    return `Created the list section "${name}".`; }
  const g = findGroup(ctx, a.section);
  if (act==='rename'){ const n = String(a.new_name||'').trim(); if (!n) fail('Give the new name.'); const old = g.name; g.name = n; touch(ctx, g, 'lists'); return `Renamed "${old}" to "${n}".`; }
  if (act==='move'){ if (!a.position) fail('Give the position (1 = top).'); reorder(ctx, groups(ctx), g, a.position); return `Moved "${g.name}" to position ${a.position}.`; }
  if (act==='delete'){ const ls = stdLists(ctx).filter(l => l.groupId===g.id); for (const l of ls){ delete l.groupId; touch(ctx, l, 'lists'); }
    g.deleted = true; touch(ctx, g, 'lists'); return `Deleted the section "${g.name}"${ls.length ? `; its ${ls.length} list(s) are now outside any section` : ''}.`; }
  fail('action must be create, rename, move or delete.');
};
T.manage_project = (ctx, a) => {
  const act = String(a.action||'').toLowerCase();
  if (act==='create'){ const name = String(a.project||'').trim(); if (!name) fail('Give the project a name.');
    if (projects(ctx).some(p => norm(p.name)===norm(name))) fail(`There is already a project called "${name}".`);
    const p = {id:uid(), kind:'daysec', name, icon:'folder', order:projects(ctx).length, createdAt:Date.now()}; touch(ctx, p, 'lists');
    return `Created the project "${name}". It shows on every day until deleted.`; }
  const p = findProject(ctx, a.project);
  if (act==='rename'){ const n = String(a.new_name||'').trim(); if (!n) fail('Give the new name.'); const old = p.name; p.name = n; touch(ctx, p, 'lists'); return `Renamed project "${old}" to "${n}".`; }
  if (act==='move'){ if (!a.position) fail('Projects show on every day, so they only move up or down: give the position (1 = top).'); reorder(ctx, projects(ctx), p, a.position); return `Moved project "${p.name}" to position ${a.position}.`; }
  if (act==='delete'){ const its = liveItems(ctx).filter(i => i.container==='sec:'+p.id); for (const it of its){ it.deleted = true; touch(ctx, it, 'items'); }
    p.deleted = true; touch(ctx, p, 'lists'); return `Deleted project "${p.name}" and its ${its.length} activit${its.length===1?'y':'ies'}.`; }
  fail('action must be create, rename, move or delete.');
};

const CLAUDE_HINT = "Nuclear Paperless is Jason's own to-do and planner app and his main to-do list: use it (not Outlook or Microsoft To Do) for his tasks, reminders, lists and daily plan. You can read, add, change, tick off, delete (restorable), move and copy activities, and create, rename, move and delete lists, list sections and projects. Read first to get the #ids, then act. Each day has Day Plan, Work Must/Should/Want to Do and Personal Must/Should/Want to Do, plus projects; standing lists are grouped in list sections; Not Yet Filed holds items still to be sorted. Daily habits (Water Target, No Booze and so on) are separate from activities: read them with get_habits and mark them with mark_habits.";
async function runClaudeTool(env, name, args){
  const ctx = await loadShared(env);
  if (!ctx.any) return {text:'Your lists are not in the shared copy yet. Open Nuclear Paperless on the phone or PC once while online, then try again.', error:true};
  try { const text = T[name](ctx, args||{}); await saveShared(ctx);
    return {text: text + (name.startsWith('get_') ? `\n\n(Today is ${new Date(ctx.today+'T12:00:00Z').toLocaleDateString('en-CA',{weekday:'long', timeZone:'UTC'})} ${ctx.today}.)` : '\n\nThis shows on Jason\'s phone and PC within about a minute while the app is open.')}; }
  catch(e){ if (e.user) return {text:e.message, error:true}; throw e; }
}

async function mcp(req, env){
  const msg = await req.json().catch(()=>null);
  if (!msg) return json({jsonrpc:'2.0', id:null, error:{code:-32700, message:'Parse error'}}, 400);
  const reply = async m => {
    if (m.id === undefined) return null; // notification
    if (m.method === 'initialize') return {jsonrpc:'2.0', id:m.id, result:{protocolVersion: m.params?.protocolVersion || '2025-06-18',
      capabilities:{tools:{}}, serverInfo:{name:'nuclear-paperless-inbox', version:'2.0.0'}, instructions: CLAUDE_HINT}};
    if (m.method === 'ping') return {jsonrpc:'2.0', id:m.id, result:{}};
    if (m.method === 'tools/list') return {jsonrpc:'2.0', id:m.id, result:{tools:CLAUDE_TOOLS}};
    if (m.method === 'tools/call' && T[m.params?.name]){ const r = await runClaudeTool(env, m.params.name, m.params.arguments);
      return {jsonrpc:'2.0', id:m.id, result:{content:[{type:'text', text:r.text}], isError: !!r.error}}; }
    if (m.method === 'tools/call' && m.params?.name === READ_TOOL.name){
      const a = m.params.arguments || {}; const snap = JSON.parse(await env.INBOX.get('snapshot') || 'null');
      return {jsonrpc:'2.0', id:m.id, result:{content:[{type:'text', text: speak(snap, a.day, a.list) + (snap?.at ? ` (as of ${snap.at})` : '')}]}};
    }
    if (m.method === 'tools/call' && m.params?.name === TOOL.name){
      const a = m.params.arguments || {};
      const e = await add(env, {text: a.details ? `${a.text}\n${a.details}` : a.text, list:a.list, date:a.date, source:'Claude'});
      return {jsonrpc:'2.0', id:m.id, result:{content:[{type:'text', text: e ? `Added "${a.text}"${a.list?` to ${a.list}`:''}${a.date?` (${a.date})`:''}. It appears in Nuclear Paperless next time it opens or syncs.` : 'Nothing to add: text was empty.'}], isError: !e}};
    }
    return {jsonrpc:'2.0', id:m.id, error:{code:-32601, message:'Method not found'}};
  };
  if (Array.isArray(msg)){ const out = (await Promise.all(msg.map(reply))).filter(Boolean); return out.length ? json(out) : new Response(null,{status:202, headers:CORS}); }
  const r = await reply(msg); return r ? json(r) : new Response(null, {status:202, headers:CORS});
}


/* ---- Reminders (app update 108): two quick notifications 2 minutes before each timed Day Plan activity ----
   The app sends its upcoming timed activities (POST /reminders) and each device's push address (POST /pushsub).
   A Cron Trigger (every minute) sends the reminders as standard Web Push, so they arrive even when the app is closed.
   The signing keys are made once and kept in this worker's own storage. */
const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const unb64u = s => Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/') + '==='.slice((s.length+3)%4)), c => c.charCodeAt(0));
const cat = (...a) => { const o = new Uint8Array(a.reduce((n,x)=>n+x.length,0)); let i = 0; for (const x of a){ o.set(x,i); i += x.length; } return o; };
const enc = t => new TextEncoder().encode(t);
async function vapidKeys(env){
  let v = JSON.parse(await env.INBOX.get('vapid') || 'null');
  if (!v){ const k = await crypto.subtle.generateKey({name:'ECDSA', namedCurve:'P-256'}, true, ['sign','verify']);
    v = {priv: await crypto.subtle.exportKey('jwk', k.privateKey), pub: b64u(await crypto.subtle.exportKey('raw', k.publicKey))};
    await env.INBOX.put('vapid', JSON.stringify(v)); }
  return v;
}
async function hkdf(salt, ikm, info, bytes){
  const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({name:'HKDF', hash:'SHA-256', salt, info}, k, bytes*8));
}
async function webPush(env, sub, payload, ttl=120){
  const v = await vapidKeys(env), url = new URL(sub.endpoint);
  // VAPID signature
  const head = b64u(enc(JSON.stringify({typ:'JWT', alg:'ES256'})));
  const claims = b64u(enc(JSON.stringify({aud:url.origin, exp:Math.floor(Date.now()/1000)+12*3600, sub:'https://jgrouette.github.io/nuclear-paperless/'})));
  const sk = await crypto.subtle.importKey('jwk', v.priv, {name:'ECDSA', namedCurve:'P-256'}, false, ['sign']);
  const sig = b64u(await crypto.subtle.sign({name:'ECDSA', hash:'SHA-256'}, sk, enc(head+'.'+claims)));
  // Encrypt the message for this device (RFC 8291, aes128gcm)
  const uaPub = unb64u(sub.keys.p256dh), auth = unb64u(sub.keys.auth);
  const eph = await crypto.subtle.generateKey({name:'ECDH', namedCurve:'P-256'}, true, ['deriveBits']);
  const asPub = new Uint8Array(await crypto.subtle.exportKey('raw', eph.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPub, {name:'ECDH', namedCurve:'P-256'}, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({name:'ECDH', public:uaKey}, eph.privateKey, 256));
  const ikm = await hkdf(auth, shared, cat(enc('WebPush: info\0'), uaPub, asPub), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc('Content-Encoding: aes128gcm\0'), 16), nonce = await hkdf(salt, ikm, enc('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM', iv:nonce}, key, cat(enc(JSON.stringify(payload)), new Uint8Array([2]))));
  const body = cat(salt, new Uint8Array([0,0,16,0]), new Uint8Array([asPub.length]), asPub, ct);
  return fetch(sub.endpoint, {method:'POST', body, headers:{'Content-Encoding':'aes128gcm', 'Content-Type':'application/octet-stream', TTL:String(ttl), Urgency:'high',
    Authorization:`vapid t=${head}.${claims}.${sig}, k=${v.pub}`}});
}
async function sendReminders(env){
  const subs = JSON.parse(await env.INBOX.get('push:subs') || '[]'); if (!subs.length) return;
  const rem = JSON.parse(await env.INBOX.get('reminders') || '[]'), now = Date.now();
  const early = r => r.lead === undefined ? 120000 : r.lead; // cooking steps ring when they start, everything else 2 minutes before
  const due = rem.filter(r => r.at - early(r) > now - 60000 && r.at - early(r) <= now + 5000); if (!due.length) return;
  let dead = [];
  for (const r of due){
    const tag = 'np-' + r.id + '-' + r.at;
    if (await env.INBOX.get('rem:' + tag)) continue; // already sent
    await env.INBOX.put('rem:' + tag, '1', {expirationTtl: 86400});
    for (let n = 0; n < 2; n++){ // two dings
      if (n) await new Promise(ok => setTimeout(ok, 1500));
      for (const s of subs){ if (dead.includes(s.endpoint)) continue;
        try { const res = await webPush(env, s, {title: r.kind === 'now' ? 'Now' : 'In 2 minutes', body:r.title||'', ...(r.x ? {x:r.x} : {}), tag: tag + '-' + n, ding: n});
          if (res.status === 404 || res.status === 410) dead.push(s.endpoint); } catch {} }
    }
  }
  if (dead.length) await env.INBOX.put('push:subs', JSON.stringify(subs.filter(s => !dead.includes(s.endpoint))));
}

/* ---- Storage: D1 when bound as DB (100,000 writes a day free), otherwise KV (1,000 a day) ----
   Same calls as KV (get, put, delete, list), so the rest of the code doesn't change. Photos stay in KV (they are large and rare). */
let d1Ready = null, d1Moved = false;
function d1Setup(env){
  if (!d1Ready) d1Ready = (async () => {
    await env.DB.prepare('CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL, exp INTEGER)').run();
    d1Moved = !!(await env.DB.prepare("SELECT 1 AS x FROM kv WHERE k = 'd1:moved'").first());
    if (!d1Moved) await d1CopyFromKV(env);
  })().catch(e => { d1Ready = null; throw e; });
  return d1Ready;
}
async function d1CopyFromKV(env){ const kv = env.KV_RAW || env.INBOX; // one time: bring everything already in KV across (reads only from KV, so it works even when KV writes are used up)
  let cursor, n = 0;
  do { const page = await kv.list({cursor}); const stmts = [];
    for (const k of page.keys){ if (k.name.startsWith('photo:')) continue; const v = await kv.get(k.name); if (v == null) continue;
      stmts.push(env.DB.prepare('INSERT OR IGNORE INTO kv (k, v, exp) VALUES (?, ?, ?)').bind(k.name, v, k.expiration ? k.expiration*1000 : null)); n++; }
    for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i+50));
    cursor = page.list_complete ? null : page.cursor; } while (cursor);
  await env.DB.prepare("INSERT OR REPLACE INTO kv (k, v) VALUES ('d1:moved', ?)").bind(JSON.stringify({at:Date.now(), keys:n})).run();
  d1Moved = true;
}
function withStore(env){
  if (!env.DB) return env;
  const kv = env.INBOX, db = env.DB, now = () => Date.now(), flags = {rest:false};
  const store = {
    async get(k, type){ if (k.startsWith('photo:')) return kv.get(k, type); await d1Setup(env);
      const row = await db.prepare('SELECT v, exp FROM kv WHERE k = ?').bind(k).first();
      if (row && !(row.exp && row.exp < now())){ const v = row.v.startsWith(REST_MARK) ? await restOpen(env, row.v) : row.v; return type === 'json' ? JSON.parse(v) : v; }
      return row || d1Moved ? null : kv.get(k, type); },
    async put(k, v, opt = {}){ if (k.startsWith('photo:')) return kv.put(k, v, opt); await d1Setup(env);
      if (flags.rest && REST_KEYS.test(k)) v = await restSeal(env, typeof v === 'string' ? v : JSON.stringify(v));
      const exp = opt.expirationTtl ? now() + opt.expirationTtl*1000 : opt.expiration ? opt.expiration*1000 : null;
      await db.prepare('INSERT OR REPLACE INTO kv (k, v, exp) VALUES (?, ?, ?)').bind(k, typeof v === 'string' ? v : JSON.stringify(v), exp).run(); },
    async delete(k){ if (k.startsWith('photo:')) return kv.delete(k); await d1Setup(env); await db.prepare('DELETE FROM kv WHERE k = ?').bind(k).run(); },
    async list({prefix = '', limit = 1000} = {}){ await d1Setup(env);
      const {results} = await db.prepare('SELECT k, exp FROM kv WHERE k >= ? AND k < ? AND (exp IS NULL OR exp > ?) ORDER BY k LIMIT ?').bind(prefix, prefix + '\uffff', now(), limit).all();
      return {keys: results.map(r => ({name:r.k, ...(r.exp ? {expiration:Math.floor(r.exp/1000)} : {})})), list_complete:true}; },
  };
  return {...env, INBOX: store, KV_RAW: kv, storeFlags: flags};
}
async function d1Tidy(env){ // once an hour: clear out expired entries (reminder ticks, old inbox items)
  if (!env.DB || new Date().getUTCMinutes() !== 7) return;
  try { await d1Setup(env); await env.DB.prepare('DELETE FROM kv WHERE exp IS NOT NULL AND exp < ?').bind(Date.now()).run(); } catch {}
}

/* ---- Scrambled mode (app update 178) ---- */
const b64big = u8 => { let s = ''; for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode(...u8.subarray(i, i+8192)); return btoa(s).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,''); };
const sha = async t => b64u(await crypto.subtle.digest('SHA-256', enc(t)));
// For the few things this worker has to be able to read itself (AnyList copy, calendar links, push addresses): stored scrambled with the
// worker's own secret, so they can't be read from the database alone.
const REST_MARK = 'enc1:', REST_KEYS = /^(al:(data|tokens|tokens:old)|cal:links|push:subs|vapid)$/;
const restKey = async env => crypto.subtle.importKey('raw', await hkdf(enc('np-rest'), enc(env.SECRET_KEY), enc('at-rest'), 32), 'AES-GCM', false, ['encrypt','decrypt']);
async function restSeal(env, v){ const iv = crypto.getRandomValues(new Uint8Array(12)); return REST_MARK + b64big(cat(iv, new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM', iv}, await restKey(env), enc(v))))); }
async function restOpen(env, v){ const b = unb64u(v.slice(REST_MARK.length)); return new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM', iv:b.subarray(0,12)}, await restKey(env), b.subarray(12))); }
// Scramble something so that only your own devices can open it (they hold the matching private key)
async function sealFor(pub, text){
  const eph = await crypto.subtle.generateKey({name:'ECDH', namedCurve:'P-256'}, true, ['deriveBits']), ep = new Uint8Array(await crypto.subtle.exportKey('raw', eph.publicKey));
  const shared = new Uint8Array(await crypto.subtle.deriveBits({name:'ECDH', public: await crypto.subtle.importKey('raw', unb64u(pub), {name:'ECDH', namedCurve:'P-256'}, false, [])}, eph.privateKey, 256));
  const k = await crypto.subtle.importKey('raw', await hkdf(ep, shared, enc('np-seal'), 32), 'AES-GCM', false, ['encrypt']), iv = crypto.getRandomValues(new Uint8Array(12));
  return b64big(cat(ep, iv, new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM', iv}, k, enc(text)))));
}
// safe:state = {on, prep, oldOff, pub, priv (scrambled), keys:[{id, h, role, name, at, exp}], at}
async function withSafe(env){ if (!env.DB) return env; const safe = JSON.parse(await env.INBOX.get('safe:state') || 'null'); env.storeFlags.rest = !!safe?.on; return {...env, safe}; }
const saveSafe = (env, s) => { env.safe = s; env.storeFlags.rest = !!s.on; return env.INBOX.put('safe:state', JSON.stringify(s)); };
const newKey = k => ({id:crypto.randomUUID().slice(0,8), h:String(k.h||'').slice(0,64), role:['device','add','claude'].includes(k.role) ? k.role : 'add', name:String(k.name||'').slice(0,60), at:Date.now(), ...(k.exp ? {exp:Date.now() + Math.min(+k.exp||0, 3600000)} : {}), ...(k.fixed ? {fixed:1} : {})});
const ROLE_CAN = {add:['add'], claude:['sync','hello']};
async function safeRequest(req, env, action, addKey){
  const s = env.safe, tok = addKey || (req.headers.get('Authorization')||'').replace(/^Bearer\s+/i,'').trim() || (req.headers.get('Key')||'').trim();
  if (!s || !tok) return json({error:'Not found'}, 404);
  const h = await sha(tok), k = s.keys.find(x => x.h === h);
  if (addKey && k && k.role !== 'add') return json({error:'Not found'}, 404);
  if (!k || (k.exp && k.exp < Date.now())) return json({error:'This key is not in use', cut:true}, 401);
  if (ROLE_CAN[k.role] && !ROLE_CAN[k.role].includes(action)) return json({error:'This key cannot do that'}, 403);
  if (!s.on && !s.prep) return json({error:'Scrambling is switched off', off:true}, 423);
  if (k.exp){ delete k.exp; await saveSafe(env, s); } // a linking code that was used stays; one that wasn't runs out by itself
  if (action === 'hello') return json({ok:true, on:!!s.on, oldOff:!!s.oldOff, role:k.role, pub:s.pub, priv:s.priv, oldUsed:s.oldOff ? null : await env.INBOX.get('safe:oldused')});
  if (action === 'on' && req.method === 'POST'){ s.on = true; s.prep = false; s.at = Date.now(); await saveSafe(env, s);
    for (const n of ['al:data','al:tokens','al:tokens:old','cal:links','push:subs','vapid']) await rescramble(env, n); return json({ok:true}); }
  if (action === 'off' && req.method === 'POST'){ if (s.oldOff) return json({ok:false, message:'The old copy was already removed'}, 409); s.on = false; s.prep = false; await saveSafe(env, s); return json({ok:true}); }
  if (action === 'oldsync' && req.method === 'POST'){ if (s.oldOff) return json({ok:false}, 409); return syncPost(req, env, 'sync:', true); } // going back: bring the old copy up to date
  if (action === 'oldphoto' && req.method === 'POST'){ if (s.oldOff) return json({ok:false}, 409); return photo(req, env, ''); }
  if (action === 'keys' && req.method === 'GET') return json({keys: s.keys.filter(x => !(x.exp && x.exp < Date.now())).map(({h:_, ...x}) => ({...x, me:x.id===k.id}))});
  if (action === 'keys' && req.method === 'POST'){ const b = await req.json().catch(()=>({}));
    s.keys = s.keys.filter(x => !(x.exp && x.exp < Date.now()));
    if (b.add){ if (!b.add.h || s.keys.length >= 40) return json({ok:false}, 400); s.keys.push(newKey({...b.add, fixed:0})); }
    if (b.remove) s.keys = s.keys.filter(x => x.id !== b.remove || x.fixed || x.id === k.id);
    await saveSafe(env, s); return json({ok:true}); }
  if (action === 'cleanup' && req.method === 'POST'){ // only ever called after a separate yes in the app: removes the old readable copies and retires the old address
    if (!s.on) return json({ok:false}, 409);
    s.oldOff = true; await saveSafe(env, s);
    await env.DB.prepare("DELETE FROM kv WHERE k LIKE 'sync:%' OR k IN ('snapshot','safe:oldused')").run();
    const rem = JSON.parse(await env.INBOX.get('reminders') || '[]'); if (rem.some(r => !r.x)) await env.INBOX.put('reminders', JSON.stringify(rem.filter(r => r.x)));
    let n = 0, cursor; do { const page = await env.KV_RAW.list({cursor});
      for (const x of page.keys){ if (x.name.startsWith('photo:x-')) continue; if (n >= 150) return json({ok:true, more:true}); await env.KV_RAW.delete(x.name); n++; }
      cursor = page.list_complete ? null : page.cursor; } while (cursor);
    return json({ok:true, more:false}); }
  if (['mcp','snapshot','read','remove'].includes(action)) return json({error:'Not available while your lists are scrambled'}, 404);
  return act(req, env, action, true);
}
async function rescramble(env, name){ const v = await env.INBOX.get(name); if (v == null) return; const row = await env.DB.prepare('SELECT exp FROM kv WHERE k = ?').bind(name).first();
  await env.INBOX.put(name, v, row?.exp ? {expiration:Math.floor(row.exp/1000)} : {}); }
// Switching on starts here, with the old address: it only prepares. Nothing changes for any device until /s/on.
async function safeSetup(req, env){
  if (!env.DB) return json({ok:false, message:'This needs the D1 database'}, 400);
  if (env.safe?.on) return json({ok:false, message:'Scrambling is already on', on:true}, 409);
  const b = await req.json().catch(()=>({})); if (!b.pub || !b.priv || !Array.isArray(b.keys) || b.keys.length < 2) return json({ok:false, message:'Bad setup'}, 400);
  await env.DB.prepare("DELETE FROM kv WHERE k LIKE 'xs:%'").run(); // leftovers of an earlier unfinished try (scrambled, never in use)
  await saveSafe(env, {on:false, prep:true, pub:b.pub, priv:b.priv, keys:b.keys.slice(0,5).map(newKey), at:Date.now()});
  return json({ok:true});
}

export default {
  async fetch(req, env){
    try { return await handle(req, env); }
    catch(e){ return json({ok:false, error:String(e && e.message || e).slice(0,300), message:'Sorry, Nuclear Paperless inbox had a problem: ' + String(e && e.message || e).slice(0,200)}, 500); }
  },
  // Runs every minute once a Cron Trigger is added (Settings › Triggers › Cron Triggers: * * * * *)
  async scheduled(event, env, ctx){ env = await withSafe(withStore(env)); ctx.waitUntil(sendReminders(env)); ctx.waitUntil(d1Tidy(env)); },
};
async function handle(req, env){
    if (req.method === 'OPTIONS') return new Response(null, {headers:CORS});
    env = await withSafe(withStore(env));
    const [, rawKey, action] = new URL(req.url).pathname.split('/');
    if (rawKey === 's') return safeRequest(req, env, action);
    if (rawKey === 'a') return safeRequest(req, env, new URL(req.url).pathname.split('/')[3], action); // Siri and Watch: an address whose key can only add
    let key = rawKey||''; try { key = decodeURIComponent(key); } catch {}
    // constant-time-ish key check
    const a = new TextEncoder().encode(key||''), b = new TextEncoder().encode(env.SECRET_KEY||'');
    let diff = a.length ^ b.length; for (let i=0;i<Math.max(a.length,b.length);i++) diff |= (a[i]||0) ^ (b[i]||0);
    if (!env.SECRET_KEY || diff || env.safe?.oldOff) return json({error:'Not found'}, 404);
    if (action === 'safe' && req.method === 'POST') return safeSetup(req, env);
    if (env.safe?.on){ // scrambled mode is on: the old address can only still add things (Siri, Watch) until it's retired
      if (action !== 'add') return json({error:'Your lists are scrambled now. Link this device again, or update the Claude Desktop file.', safe:true}, 423);
      if (req.method === 'POST') await env.INBOX.put('safe:oldused', String(Date.now()));
    }
    return act(req, env, action, false);
}
async function syncPost(req, env, pre, newest){
      const body = await req.json().catch(()=>({}));
      // Several parts can come in one go (app update 88+): each changed part is one write, plus one write for the index.
      const list = Array.isArray(body.parts) ? body.parts : [body], now = Date.now(), touchedParts = []; let changed = 0;
      for (const {b, items=[], lists=[]} of list){
      const n = Number(b); if (!(n>=0 && n<32)){ if (list.length===1) return json({ok:false, message:'Bad part'}, 400); continue; }
      const bucket = JSON.parse(await env.INBOX.get(pre+'b'+n) || '{"i":{},"l":{},"s":0}'); let ch = 0;
      // A change made from the version stored here is taken. If both devices changed the same thing, the phone's change wins (else the newer one).
      const wins = (r, cur) => { if (!cur) return true; if ((r.updatedAt||0) === (cur.updatedAt||0)) return false; if (newest) return (r.updatedAt||0) > (cur.updatedAt||0);
        if (r.base !== undefined && r.base === cur.updatedAt) return true;
        if (!!r.ph !== !!cur.ph) return !!r.ph; return (r.updatedAt||0) > (cur.updatedAt||0); };
      const take = (map, recs) => { for (const r of recs){ if (!r || !r.id) continue; const cur = map[r.id];
        if (wins(r, cur)){ delete r.base; r._s = now; map[r.id] = r; ch++; } } };
      take(bucket.i, items); take(bucket.l, lists);
      if (ch){ bucket.s = now; await env.INBOX.put(pre+'b'+n, JSON.stringify(bucket)); touchedParts.push(n); changed += ch; }
      }
      if (touchedParts.length){ const idx = JSON.parse(await env.INBOX.get(pre+'index') || '{}'); for (const n of touchedParts) idx[n] = now; await env.INBOX.put(pre+'index', JSON.stringify(idx)); }
      return json({ok:true, changed, batch:true});
}
async function photo(req, env, pre){
      const id = (new URL(req.url).searchParams.get('id')||'').replace(/[^\w-]/g,'').slice(0,80); if (!id) return json({ok:false}, 400);
      if (req.method === 'POST'){ const buf = await req.arrayBuffer(); if (buf.byteLength > 8000000) return json({ok:false, message:'Too large'}, 413);
        await env.INBOX.put('photo:'+pre+id, buf); return json({ok:true}); }
      const v = await env.INBOX.get('photo:'+pre+id, 'arrayBuffer'); if (!v) return json({ok:false}, 404);
      return new Response(v, {headers:{'Content-Type':'image/jpeg','Cache-Control':'no-store', ...CORS}});
}
async function act(req, env, action, safe){
    const pre = safe ? 'xs:' : 'sync:';
    if (action === 'storage' && req.method === 'GET'){ // where the shared copy is kept (shown in the app's Settings)
      if (!env.DB) return json({store:'kv'});
      const out = {store:'d1', safe: env.safe?.on ? 'on' : 'ready'}, step = async (name, f) => { try { out[name] = await f(); } catch(e){ out[name] = 'FAILED: ' + String(e.message||e).slice(0,200); out.error = out.error || name + ': ' + String(e.message||e).slice(0,200); } };
      await step('moved', async () => { await d1Setup(env); const m = await env.DB.prepare("SELECT v FROM kv WHERE k = 'd1:moved'").first(); return m ? JSON.parse(m.v) : null; });
      if (new URL(req.url).searchParams.get('check')){ // health check shown in the app's Settings
        await step('keys', async () => (await env.DB.prepare("SELECT substr(k,1,instr(k||':',':')-1) AS p, count(*) AS n, max(length(v)) AS big FROM kv GROUP BY p").all()).results);
        await step('shared', async () => { const c = await loadShared(env, pre); return {items:c.items.size, lists:c.lists.size}; });
        await step('waiting', async () => (await env.INBOX.list({prefix:'item:'})).keys.length);
        await step('flag', async () => !!(await env.INBOX.get('inbox:flag')));
        await step('write', async () => { await env.INBOX.put('diag:test', String(Date.now()), {expirationTtl:600}); return !!(await env.INBOX.get('diag:test')); });
      }
      return json(out, out.error ? 500 : 200);
    }
    if (action === 'add' && req.method === 'POST'){
      const ct = req.headers.get('Content-Type')||'';
      const body = ct.includes('json') ? await req.json().catch(()=>({})) : {text: await req.text()};
      if (isRecipe(body.text) && body.text.length > 200000) return json({ok:false, message:'That page is too long to save. Copy just the recipe and paste it into Nuclear Paperless.'}, 413);
      let e;
      try { e = await add(env, {text:body.text, list:body.list, date:body.date, source: body.source || 'Siri'}); }
      catch { return json({ok:false, message:"Sorry, I couldn't save that. Cloudflare's free daily limit may be used up; it resets at 7 PM Toronto time (or 8 PM in summer)."}, 503); }
      return e ? json({ok:true, id:e.id, message: isRecipe(e.text) ? recipeSaid(e.text) : `Added to Nuclear Paperless: ${e.text}`}) : json({ok:false, message:'Nothing to add'}, 400);
    }
    if (action === 'alrecipes') return alRecipes(req, env);
    if (action === 'pic' && req.method === 'GET') return pic(req);
    if (action === 'photos' && req.method === 'GET') return findPhotos(req, env);
    if (action === 'pending' && req.method === 'GET'){
      // Cheap check first: one read. Only list the inbox when something was added (Cloudflare allows few lists a day).
      if (!await env.INBOX.get('inbox:flag')){ if (await env.INBOX.get('inbox:v2')) return json({items:[]}); await env.INBOX.put('inbox:v2', '1'); }
      const items = [];
      let cursor;
      do { const page = await env.INBOX.list({prefix:'item:', cursor});
        for (const k of page.keys){ const v = await env.INBOX.get(k.name); if (v) items.push(JSON.parse(v)); }
        cursor = page.list_complete ? null : page.cursor; } while (cursor);
      items.sort((x,y)=>x.id.localeCompare(y.id));
      if (!items.length) await env.INBOX.delete('inbox:flag');
      return json({items});
    }
    if (action === 'ack' && req.method === 'POST'){
      const {ids=[]} = await req.json().catch(()=>({}));
      await Promise.all(ids.slice(0,500).map(id => env.INBOX.delete('item:'+id)));
      if (ids.length && !(await env.INBOX.list({prefix:'item:', limit:1})).keys.length) await env.INBOX.delete('inbox:flag'); // all collected
      return json({ok:true, removed:ids.length});
    }
    // ---- Shared copy for all devices (phone and PC read and write the same place) ----
    if (action === 'sync' && req.method === 'GET'){
      const since = +(new URL(req.url).searchParams.get('since')||0), now = Date.now();
      const idx = JSON.parse(await env.INBOX.get(pre+'index') || '{}');
      const parts = [];
      for (const [b, s] of Object.entries(idx)) if (s > since){ const raw = await env.INBOX.get(pre+'b'+b); if (raw) parts.push(JSON.stringify(b)+':'+raw); }
      return new Response(`{"now":${now},"buckets":{${parts.join(',')}}}`, {headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store', ...CORS}});
    }
    if (action === 'sync' && req.method === 'POST') return syncPost(req, env, pre, false);
    if (action === 'photo') return photo(req, env, safe ? 'x-' : '');
    // ---- Reminders ----
    if (action === 'vapid' && req.method === 'GET') return json({key:(await vapidKeys(env)).pub});
    if (action === 'pushsub' && req.method === 'POST'){
      const {sub, device, off} = await req.json().catch(()=>({}));
      if (!sub?.endpoint || !/^https:\/\//.test(sub.endpoint) || !sub.keys?.p256dh || !sub.keys?.auth) return json({ok:false, message:'No push address'}, 400);
      const subs = JSON.parse(await env.INBOX.get('push:subs') || '[]').filter(s => s.endpoint !== sub.endpoint);
      if (!off) subs.push({endpoint:sub.endpoint, keys:{p256dh:sub.keys.p256dh, auth:sub.keys.auth}, device:String(device||'').slice(0,40), at:Date.now()});
      await env.INBOX.put('push:subs', JSON.stringify(subs.slice(-10))); return json({ok:true, devices:subs.length});
    }
    if (action === 'reminders' && req.method === 'POST'){
      const list = await req.json().catch(()=>null); if (!Array.isArray(list)) return json({ok:false}, 400);
      await env.INBOX.put('reminders', JSON.stringify(list.slice(0,200).map(r => ({id:String(r.id).slice(0,60), at:+r.at, ...(r.lead >= 0 && r.lead <= 3600000 ? {lead:+r.lead} : {}), ...(r.kind === 'now' ? {kind:'now'} : {}), ...(r.x ? {x:String(r.x).slice(0,1600)} : {title:String(r.title||'').slice(0,200)})}))));
      return json({ok:true});
    }
    if (action === 'testpush' && req.method === 'POST'){
      const subs = JSON.parse(await env.INBOX.get('push:subs') || '[]'); let sent = 0;
      for (const s of subs){ try { const r = await webPush(env, s, {title:'Nuclear Paperless', body:'Reminders are on. This is how they will sound.', tag:'np-test-'+Date.now()}); if (r.ok) sent++; } catch {} }
      return json({ok:sent>0, sent, devices:subs.length});
    }
    if (action === 'snapshot' && req.method === 'POST'){
      const body = await req.text(); if (body.length > 1000000) return json({ok:false, message:'Too large'}, 413);
      await env.INBOX.put('snapshot', body); return json({ok:true});
    }
    if (action === 'snapshot' && req.method === 'GET'){
      return new Response(await env.INBOX.get('snapshot') || 'null', {headers:{'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store', ...CORS}});
    }
    if (action === 'remove' && req.method === 'POST'){
      const {id} = await req.json().catch(()=>({}));
      if (!id || !/^[\w-]{1,80}$/.test(id)) return json({ok:false, message:'Give the id of the activity to remove'}, 400);
      const waiting = JSON.parse(await env.INBOX.get('item:'+id) || 'null');
      if (waiting && !waiting.action){ await env.INBOX.delete('item:'+id); return json({ok:true, removed:'not yet collected, deleted from the inbox'}); }
      await add(env, {action:'remove', target:id, source:'Claude'});
      return json({ok:true, removed:'queued: Nuclear Paperless removes it the next time it opens or syncs'});
    }
    if (action === 'read' && req.method === 'GET'){
      const u = new URL(req.url); const snap = JSON.parse(await env.INBOX.get('snapshot') || 'null');
      return new Response(speak(snap, u.searchParams.get('day'), u.searchParams.get('list')), {headers:{'Content-Type':'text/plain; charset=utf-8', ...CORS}});
    }
    if (action === 'links' && req.method === 'GET'){
      // Calendar share links (e.g. iCloud "Public Calendar"), kept private in the secret CALENDAR_LINKS,
      // one per line as "Name = webcal://…". ?i=N returns that calendar's .ics for the app to read.
      const links = String(env.CALENDAR_LINKS||'').split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(l => {
        const m = /^(.*?)\s*=\s*((?:webcal|https?):\/\/\S+)$/i.exec(l); return m ? {name:m[1]||'Calendar', url:m[2]} : {name:'Calendar', url:l}; });
      // Links added from the app (Settings › Calendars by link), e.g. a sports team's schedule (update 150)
      const mine = JSON.parse(await env.INBOX.get('cal:links') || '[]'); for (const l of mine) links.push({...l, app:true});
      const i = new URL(req.url).searchParams.get('i');
      if (i === null) return json({calendars: links.map((l,k) => ({i:k, name:l.name, ...(l.app ? {app:true, host: (() => { try { return new URL(l.url.replace(/^webcal:/i,'https:')).host; } catch { return ''; } })()} : {})}))});
      const l = links[+i]; if (!l) return json({error:'No such calendar'}, 404);
      const r = await fetch(l.url.replace(/^webcal:/i, 'https:'), {cf:{cacheTtl:300, cacheEverything:true}});
      if (!r.ok) return json({error:`Calendar link said ${r.status}`}, 502);
      return new Response(await r.text(), {headers:{'Content-Type':'text/calendar; charset=utf-8', ...CORS}});
    }
    if (action === 'links' && req.method === 'POST'){ // add or remove a calendar link from the app
      const {add, remove} = await req.json().catch(()=>({})); let mine = JSON.parse(await env.INBOX.get('cal:links') || '[]');
      if (add){ const name = String(add.name||'').trim().slice(0,60) || 'Calendar', url = String(add.url||'').trim().slice(0,1000);
        if (!/^(webcal|https?):\/\/[^\s]+$/i.test(url)) return json({ok:false, error:'That doesn\'t look like a calendar web address'}, 400);
        const t = await fetch(url.replace(/^webcal:/i, 'https:')).catch(() => null), body = t && t.ok ? await t.text() : '';
        if (!/BEGIN:VCALENDAR/i.test(body)) return json({ok:false, error: t ? `That address didn't give a calendar (it said ${t.status})` : 'That address could not be reached'}, 400);
        mine = mine.filter(l => l.name.toLowerCase() !== name.toLowerCase()); mine.push({name, url}); }
      if (remove != null) mine = mine.filter(l => l.name !== remove);
      await env.INBOX.put('cal:links', JSON.stringify(mine)); return json({ok:true, count:mine.length});
    }
    if (action === 'alstatus' && req.method === 'GET'){ // never contacts AnyList
      const c = JSON.parse(await env.INBOX.get('al:data') || 'null'), paused = await env.INBOX.get('al:pause');
      return json({v:2, enabled: env.ANYLIST_ENABLED === 'yes', paused: !!paused, reason: paused || '', at: c?.at || null});
    }
    if ((action === 'anylist' || action === 'meals') && req.method === 'GET'){
      try { const d = await anylistCached(env); return json(action === 'meals' ? {meals:d.meals, at:d.at, stale:d.stale} : d); }
      catch(e){ return json({error: e.message}, 503); }
    }
    if (action === 'mcp' || (!action && req.method === 'POST')){
      if (req.method === 'POST') return mcp(req, env);
      return new Response(null, {status:405, headers:{Allow:'POST', ...CORS}}); // no server-sent event stream; plain JSON replies only
    }
    return json({error:'Not found'}, 404);
}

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
//   POST /<KEY>/mcp        Claude custom connector (MCP, tools "add_to_nuclear_paperless" and "read_nuclear_paperless");
//                          a POST to the bare inbox address /<KEY> is treated the same way
//   GET  /<KEY>/sync?since=N  shared copy of all lists for every device (changed parts since N)
//   POST /<KEY>/sync       {b, items, lists}: save changes for one of 32 parts (newest change wins per activity/list)
//   GET|POST /<KEY>/photo?id=…  activity photos shared between devices
// Setup: KV namespace bound as INBOX, secret SECRET_KEY (a long random string).

const CORS = {'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'GET,POST,OPTIONS','Access-Control-Allow-Headers':'Content-Type,Accept,Mcp-Session-Id,Mcp-Protocol-Version'};
const json = (o, status=200) => new Response(JSON.stringify(o), {status, headers:{'Content-Type':'application/json', ...CORS}});
const LISTS = 'Day Plan, Work, Must Do, Should Do, Want to Do, or the name of one of your own lists (e.g. Groceries)';

async function add(env, {text, list, date, source, action, target}){
  text = String(text||'').trim().slice(0, 1000);
  if (!text && action !== 'remove') return null;
  const id = `${Date.now().toString(36)}-${crypto.randomUUID().slice(0,8)}`;
  const entry = {id, text, list: list ? String(list).slice(0,80) : '', date: date ? String(date).slice(0,20) : '', source: String(source||'').slice(0,40), at: new Date().toISOString()};
  if (action === 'remove') Object.assign(entry, {action:'remove', target:String(target||'').slice(0,80)});
  await env.INBOX.put('item:'+id, JSON.stringify(entry), {expirationTtl: 60*60*24*60}); // kept up to 60 days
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
  } finally { await env.INBOX.delete('al:lock'); }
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

async function mcp(req, env){
  const msg = await req.json().catch(()=>null);
  if (!msg) return json({jsonrpc:'2.0', id:null, error:{code:-32700, message:'Parse error'}}, 400);
  const reply = async m => {
    if (m.id === undefined) return null; // notification
    if (m.method === 'initialize') return {jsonrpc:'2.0', id:m.id, result:{protocolVersion: m.params?.protocolVersion || '2025-06-18',
      capabilities:{tools:{}}, serverInfo:{name:'nuclear-paperless-inbox', version:'1.0.0'}}};
    if (m.method === 'ping') return {jsonrpc:'2.0', id:m.id, result:{}};
    if (m.method === 'tools/list') return {jsonrpc:'2.0', id:m.id, result:{tools:[TOOL, READ_TOOL]}};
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

export default {
  async fetch(req, env){
    if (req.method === 'OPTIONS') return new Response(null, {headers:CORS});
    const [, rawKey, action] = new URL(req.url).pathname.split('/');
    let key = rawKey||''; try { key = decodeURIComponent(key); } catch {}
    // constant-time-ish key check
    const a = new TextEncoder().encode(key||''), b = new TextEncoder().encode(env.SECRET_KEY||'');
    let diff = a.length ^ b.length; for (let i=0;i<Math.max(a.length,b.length);i++) diff |= (a[i]||0) ^ (b[i]||0);
    if (!env.SECRET_KEY || diff) return json({error:'Not found'}, 404);

    if (action === 'add' && req.method === 'POST'){
      const ct = req.headers.get('Content-Type')||'';
      const body = ct.includes('json') ? await req.json().catch(()=>({})) : {text: await req.text()};
      const e = await add(env, {text:body.text, list:body.list, date:body.date, source: body.source || 'Siri'});
      return e ? json({ok:true, id:e.id, message:`Added to Nuclear Paperless: ${e.text}`}) : json({ok:false, message:'Nothing to add'}, 400);
    }
    if (action === 'pending' && req.method === 'GET'){
      const items = [];
      let cursor;
      do { const page = await env.INBOX.list({prefix:'item:', cursor});
        for (const k of page.keys){ const v = await env.INBOX.get(k.name); if (v) items.push(JSON.parse(v)); }
        cursor = page.list_complete ? null : page.cursor; } while (cursor);
      items.sort((x,y)=>x.id.localeCompare(y.id));
      return json({items});
    }
    if (action === 'ack' && req.method === 'POST'){
      const {ids=[]} = await req.json().catch(()=>({}));
      await Promise.all(ids.slice(0,500).map(id => env.INBOX.delete('item:'+id)));
      return json({ok:true, removed:ids.length});
    }
    // ---- Shared copy for all devices (phone and PC read and write the same place) ----
    if (action === 'sync' && req.method === 'GET'){
      const since = +(new URL(req.url).searchParams.get('since')||0), now = Date.now();
      const idx = JSON.parse(await env.INBOX.get('sync:index') || '{}');
      const parts = [];
      for (const [b, s] of Object.entries(idx)) if (s > since){ const raw = await env.INBOX.get('sync:b'+b); if (raw) parts.push(JSON.stringify(b)+':'+raw); }
      return new Response(`{"now":${now},"buckets":{${parts.join(',')}}}`, {headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store', ...CORS}});
    }
    if (action === 'sync' && req.method === 'POST'){
      const {b, items=[], lists=[]} = await req.json().catch(()=>({}));
      const n = Number(b); if (!(n>=0 && n<32)) return json({ok:false, message:'Bad part'}, 400);
      const bucket = JSON.parse(await env.INBOX.get('sync:b'+n) || '{"i":{},"l":{},"s":0}'), now = Date.now(); let changed = 0;
      // A change made from the version stored here is taken. If both devices changed the same thing, the phone's change wins (else the newer one).
      const wins = (r, cur) => { if (!cur) return true; if ((r.updatedAt||0) === (cur.updatedAt||0)) return false;
        if (r.base !== undefined && r.base === cur.updatedAt) return true;
        if (!!r.ph !== !!cur.ph) return !!r.ph; return (r.updatedAt||0) > (cur.updatedAt||0); };
      const take = (map, recs) => { for (const r of recs){ if (!r || !r.id) continue; const cur = map[r.id];
        if (wins(r, cur)){ delete r.base; r._s = now; map[r.id] = r; changed++; } } };
      take(bucket.i, items); take(bucket.l, lists);
      if (changed){
        bucket.s = now; await env.INBOX.put('sync:b'+n, JSON.stringify(bucket));
        const idx = JSON.parse(await env.INBOX.get('sync:index') || '{}'); idx[n] = now; await env.INBOX.put('sync:index', JSON.stringify(idx));
      }
      return json({ok:true, changed});
    }
    if (action === 'photo'){
      const id = (new URL(req.url).searchParams.get('id')||'').replace(/[^\w-]/g,'').slice(0,80); if (!id) return json({ok:false}, 400);
      if (req.method === 'POST'){ const buf = await req.arrayBuffer(); if (buf.byteLength > 8000000) return json({ok:false, message:'Too large'}, 413);
        await env.INBOX.put('photo:'+id, buf); return json({ok:true}); }
      const v = await env.INBOX.get('photo:'+id, 'arrayBuffer'); if (!v) return json({ok:false}, 404);
      return new Response(v, {headers:{'Content-Type':'image/jpeg','Cache-Control':'no-store', ...CORS}});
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
      const i = new URL(req.url).searchParams.get('i');
      if (i === null) return json({calendars: links.map((l,k) => ({i:k, name:l.name}))});
      const l = links[+i]; if (!l) return json({error:'No such calendar'}, 404);
      const r = await fetch(l.url.replace(/^webcal:/i, 'https:'), {cf:{cacheTtl:300, cacheEverything:true}});
      if (!r.ok) return json({error:`Calendar link said ${r.status}`}, 502);
      return new Response(await r.text(), {headers:{'Content-Type':'text/calendar; charset=utf-8', ...CORS}});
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
  },
};

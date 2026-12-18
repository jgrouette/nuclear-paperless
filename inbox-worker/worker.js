// Nuclear Paperless voice inbox: a tiny private mailbox that Siri and Claude drop activities into.
// Nuclear Paperless collects them the next time it opens or syncs, then clears them here.
// Every address contains the secret key, so only you (and the tools you give the address to) can use it.
//   POST /<KEY>/add        {"text":"must do call the dentist","list":"must","date":"tomorrow"}  (Siri Shortcut)
//   GET  /<KEY>/pending    -> waiting activities (Nuclear Paperless)
//   POST /<KEY>/ack        {"ids":[...]} -> remove collected ones (Nuclear Paperless)
//   POST /<KEY>/mcp        Claude custom connector (MCP, tool "add_to_nuclear_paperless")
// Setup: KV namespace bound as INBOX, secret SECRET_KEY (a long random string).

const CORS = {'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'GET,POST,OPTIONS','Access-Control-Allow-Headers':'Content-Type,Accept,Mcp-Session-Id,Mcp-Protocol-Version'};
const json = (o, status=200) => new Response(JSON.stringify(o), {status, headers:{'Content-Type':'application/json', ...CORS}});
const LISTS = 'Day Plan, Work, Must Do, Should Do, Want to Do, or the name of one of your own lists (e.g. Groceries)';

async function add(env, {text, list, date, source}){
  text = String(text||'').trim().slice(0, 1000);
  if (!text) return null;
  const id = `${Date.now().toString(36)}-${crypto.randomUUID().slice(0,8)}`;
  const entry = {id, text, list: list ? String(list).slice(0,80) : '', date: date ? String(date).slice(0,20) : '', source: source||'', at: new Date().toISOString()};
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

async function mcp(req, env){
  const msg = await req.json().catch(()=>null);
  if (!msg) return json({jsonrpc:'2.0', id:null, error:{code:-32700, message:'Parse error'}}, 400);
  const reply = async m => {
    if (m.id === undefined) return null; // notification
    if (m.method === 'initialize') return {jsonrpc:'2.0', id:m.id, result:{protocolVersion: m.params?.protocolVersion || '2025-06-18',
      capabilities:{tools:{}}, serverInfo:{name:'nuclear-paperless-inbox', version:'1.0.0'}}};
    if (m.method === 'ping') return {jsonrpc:'2.0', id:m.id, result:{}};
    if (m.method === 'tools/list') return {jsonrpc:'2.0', id:m.id, result:{tools:[TOOL]}};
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
    const [, key, action] = new URL(req.url).pathname.split('/');
    // constant-time-ish key check
    const a = new TextEncoder().encode(key||''), b = new TextEncoder().encode(env.SECRET_KEY||'');
    let diff = a.length ^ b.length; for (let i=0;i<Math.max(a.length,b.length);i++) diff |= (a[i]||0) ^ (b[i]||0);
    if (!env.SECRET_KEY || diff) return json({error:'Not found'}, 404);

    if (action === 'add' && req.method === 'POST'){
      const ct = req.headers.get('Content-Type')||'';
      const body = ct.includes('json') ? await req.json().catch(()=>({})) : {text: await req.text()};
      const e = await add(env, {...body, source: body.source || 'Siri'});
      return e ? json({ok:true, message:`Added to Nuclear Paperless: ${e.text}`}) : json({ok:false, message:'Nothing to add'}, 400);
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
    if (action === 'mcp'){
      if (req.method === 'POST') return mcp(req, env);
      return new Response(null, {status:405, headers:{Allow:'POST', ...CORS}});
    }
    return json({error:'Not found'}, 404);
  },
};

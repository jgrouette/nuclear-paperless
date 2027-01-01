/* Nuclear Paperless for Claude Desktop, scrambled mode. Runs only on this computer.
   It downloads the scrambled lists, opens them here with the code you pasted, lets Claude's tools work on them,
   and scrambles every change again before sending it back. build.js puts the tools from inbox-worker/worker.js in front of this. */
'use strict';
const C = globalThis.crypto?.subtle ? globalThis.crypto : require('crypto').webcrypto; if (!globalThis.crypto) globalThis.crypto = C;
const TE = new TextEncoder(), TD = new TextDecoder();
const e64 = u => Buffer.from(u).toString('base64url'), d64 = t => new Uint8Array(Buffer.from(t, 'base64url'));
const CODE = String(process.env.NP_CODE || '').replace(/\s+/g, '').split('.');
let K = null;
async function keys(){
  if (K) return K;
  let host = ''; try { host = TD.decode(d64(CODE[2] || '')); } catch {}
  if (CODE[0] !== 'NPC1' || CODE.length !== 4 || !/^https:\/\/[^/]+$/.test(host) || d64(CODE[1]).length !== 32) fail('The code for Claude is missing or incomplete. In Nuclear Paperless on this PC: Settings › Online privacy › Copy code for Claude. Then paste it in Claude Desktop › Settings › Extensions › Nuclear Paperless.');
  const root = await C.subtle.importKey('raw', d64(CODE[1]), 'HKDF', false, ['deriveBits']);
  const sub = async info => C.subtle.deriveBits({name:'HKDF', hash:'SHA-256', salt:new Uint8Array(0), info:TE.encode(info)}, root, 256);
  return K = {host, token:CODE[3], dk:await C.subtle.importKey('raw', await sub('np-data'), 'AES-GCM', false, ['encrypt','decrypt']), hk:await C.subtle.importKey('raw', await sub('np-ids'), {name:'HMAC', hash:'SHA-256'}, false, ['sign'])};
}
const sid = async id => e64(await C.subtle.sign('HMAC', K.hk, TE.encode(String(id)))).slice(0, 24);
async function call(path, body){
  const k = await keys(); let r;
  try { r = await fetch(k.host + '/s' + path, {method: body ? 'POST' : 'GET', headers:{Authorization:'Bearer ' + k.token, 'Content-Type':'application/json'}, body: body && JSON.stringify(body)}); }
  catch { fail('Could not reach the Nuclear Paperless inbox. Check the internet connection.'); }
  if (r.status === 401) fail('This computer\'s code for Claude was cut off. Copy a new one: Nuclear Paperless › Settings › Online privacy › Copy code for Claude.');
  if (r.status === 423) fail('Scrambling is switched off in Nuclear Paperless, so this version of the Claude file can\'t be used. Install the earlier file again.');
  if (!r.ok) fail('The Nuclear Paperless inbox said ' + r.status + '. Try again in a minute.');
  return r.json();
}
const parts = new Map(); let seen = 0; // what was downloaded, opened; only changes are fetched after the first time
async function pull(){
  await keys(); const since = Math.max(0, seen - 120000), j = await call('/sync?since=' + since);
  for (const [b, raw] of Object.entries(j.buckets || {})){ const p = parts.get(b) || {i:{}, l:{}}; parts.set(b, p);
    for (const kind of ['i','l']) for (const e of Object.values(raw[kind] || {})){ if ((e._s || 0) <= since) continue;
      const x = d64(e.x), r = JSON.parse(TD.decode(await C.subtle.decrypt({name:'AES-GCM', iv:x.subarray(0,12), additionalData:TE.encode(e.id)}, K.dk, x.subarray(12)))); r._s = e._s; p[kind][r.id] = r; } }
  seen = j.now;
}
// Stands in for the inbox's storage, so the same tools that used to run in Cloudflare run here on opened data
const store = {
  async get(k){ if (k === 'sync:index'){ await pull(); return JSON.stringify(Object.fromEntries([...parts.keys()].map(b => [b, 1]))); }
    const m = /^sync:b(\d+)$/.exec(k); return m && parts.has(m[1]) ? JSON.stringify(parts.get(m[1])) : null; },
  async put(k, v){ const m = /^sync:b(\d+)$/.exec(k); if (!m) return; const next = JSON.parse(v), cur = parts.get(m[1]) || {i:{}, l:{}}, out = {b:+m[1], items:[], lists:[]};
    for (const [kind, name] of [['i','items'],['l','lists']]) for (const r of Object.values(next[kind] || {})){ const was = cur[kind][r.id]; if (was && was.updatedAt === r.updatedAt) continue;
      const {_s, base, ...rest} = r, id = await sid(r.id), iv = C.getRandomValues(new Uint8Array(12)), ct = new Uint8Array(await C.subtle.encrypt({name:'AES-GCM', iv, additionalData:TE.encode(id)}, K.dk, TE.encode(JSON.stringify(rest))));
      out[name].push({id, updatedAt:r.updatedAt, ...(was ? {base:was.updatedAt} : {}), x:e64(Buffer.concat([iv, ct]))}); }
    if (out.items.length || out.lists.length){ await call('/sync', {parts:[out]}); parts.set(m[1], {i:next.i || {}, l:next.l || {}}); } },
  async delete(){}, async list(){ return {keys:[], list_complete:true}; },
};
const env = {INBOX:store};
async function answer(m){
  const ok = result => ({jsonrpc:'2.0', id:m.id, result});
  if (m.id === undefined) return null;
  if (m.method === 'initialize') return ok({protocolVersion:m.params?.protocolVersion || '2025-06-18', capabilities:{tools:{}}, serverInfo:{name:'nuclear-paperless', version:'3.0.0'}, instructions:CLAUDE_HINT});
  if (m.method === 'ping') return ok({});
  if (m.method === 'tools/list') return ok({tools:CLAUDE_TOOLS.filter(t => T[t.name])});
  if (m.method === 'tools/call' && Object.hasOwn(T, m.params?.name)){
    try { const r = await runClaudeTool(env, m.params.name, m.params.arguments); return ok({content:[{type:'text', text:r.text}], isError:!!r.error}); }
    catch(e){ return ok({content:[{type:'text', text:e.user ? e.message : 'Something went wrong: ' + e.message}], isError:true}); } }
  return {jsonrpc:'2.0', id:m.id, error:{code:-32601, message:'Method not found'}};
}
let buf = '', queue = Promise.resolve(); // one at a time, so two changes never cross
process.stdin.setEncoding('utf8');
process.stdin.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0){ const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!l) continue; let m; try { m = JSON.parse(l); } catch { continue; }
  queue = queue.then(() => answer(m)).then(o => { if (o) process.stdout.write(JSON.stringify(o) + '\n'); }).catch(() => {}); } });
process.stdin.on('end', () => queue.then(() => process.exit(0)));

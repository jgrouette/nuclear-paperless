// Makes claude-desktop/nuclear-paperless-scrambled.mcpb: node claude-desktop/scrambled/build.js
// Run it again whenever Claude's tools in inbox-worker/worker.js change.
const fs = require('fs'), os = require('os'), path = require('path'), {execFileSync} = require('child_process');
const root = path.join(__dirname, '..', '..'), out = fs.mkdtempSync(path.join(os.tmpdir(), 'np-'));
const old = JSON.parse(fs.readFileSync(path.join(root, 'claude-desktop/extension/manifest.json'), 'utf8'));
const worker = fs.readFileSync(path.join(root, 'inbox-worker/worker.js'), 'utf8').replace(/\nexport default \{/, '\nconst inboxWorker = {');
fs.mkdirSync(path.join(out, 'server'));
fs.writeFileSync(path.join(out, 'server/index.js'), worker + '\n{\n' + fs.readFileSync(path.join(__dirname, 'connector.js'), 'utf8') + '\n}\n');
fs.copyFileSync(path.join(root, 'claude-desktop/extension/icon.png'), path.join(out, 'icon.png'));
const tools = [...old.tools, {name:'get_habits', description:'See how the habits are going'}, {name:'mark_habits', description:'Mark habits done or missed'}];
fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify({...old, version:'3.0.0', tools,
  long_description:'Works on your scrambled Nuclear Paperless lists. They are opened only on this computer. Claude can read and change your lists and mark habits. Changes show on your phone and PC within about a minute.',
  server:{type:'node', entry_point:'server/index.js', mcp_config:{command:'node', args:['${__dirname}/server/index.js'], env:{NP_CODE:'${user_config.claude_code}'}}},
  user_config:{claude_code:{type:'string', title:'Code for Claude', description:'From Nuclear Paperless on this PC: Settings > Online privacy > Copy code for Claude.', sensitive:true, required:true}},
  compatibility:{platforms:['win32','darwin'], runtimes:{node:'>=18.0.0'}}}, null, 2));
const file = path.join(root, 'claude-desktop/nuclear-paperless-scrambled.mcpb'); fs.rmSync(file, {force:true});
execFileSync('zip', ['-qr', file, '.'], {cwd:out}); fs.rmSync(out, {recursive:true}); console.log('made', file);

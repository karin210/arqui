// Dev helper: start the server, do the MCP handshake, call one tool, print the reply.
// Usage: node scripts/call.mjs <payload.json> [toolName]
//        node scripts/call.mjs --list
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const [arg, tool = 'request_decision'] = process.argv.slice(2);
if (!arg) {
  console.error('Usage: node scripts/call.mjs <payload.json> [toolName] | --list');
  process.exit(1);
}

const serverPath = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const child = spawn(process.execPath, [serverPath], { stdio: ['pipe', 'pipe', 'inherit'] });
const send = (msg) => child.stdin.write(JSON.stringify(msg) + '\n');

let buf = '';
child.stdout.on('data', (chunk) => {
  buf += chunk;
  let nl;
  while ((nl = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, nl);
    buf = buf.slice(nl + 1);
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    if (msg.id === 2) {
      console.log(JSON.stringify(msg.result ?? msg.error, null, 2));
      child.kill();
    }
  }
});

send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'call.mjs', version: '0' } } });
send({ jsonrpc: '2.0', method: 'notifications/initialized' });
if (arg === '--list') {
  send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
} else {
  const args = JSON.parse(readFileSync(arg, 'utf8'));
  // The examples leave projectRoot out (it is machine-specific): use this folder, as an agent would its own.
  if (tool === 'request_decision' && !args.projectRoot) args.projectRoot = process.cwd();
  send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: tool, arguments: args } });
}

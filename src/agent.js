const os = require('node:os');
const path = require('node:path');
const { fork } = require('node:child_process');
const { http, send, readJson, requestJson } = require('./http');

const name = process.env.NODE_NAME || os.hostname();
const controller = (process.env.CONTROLLER_URL || 'http://127.0.0.1:8080').replace(/\/$/, '');
const port = Number(process.env.AGENT_PORT || 8090);
const instances = new Map();
const workloadFile = path.join(__dirname, 'workload.js');

function snapshot() {
  return [...instances.values()].map(item => ({
    replicaId: item.replicaId, state: item.state, port: item.port,
    startedAt: item.startedAt, uptimeSeconds: item.startedAt ? Math.floor((Date.now() - Date.parse(item.startedAt)) / 1000) : 0
  }));
}

async function launch(config) {
  const replicaId = String(config.replicaId || '');
  if (!replicaId) throw new Error('replicaId is required');
  if (instances.has(replicaId)) return instances.get(replicaId);
  const child = fork(workloadFile, [], {
    env: { ...process.env, ...(config.env || {}), REPLICA_ID: replicaId, NODE_NAME: name, HOST: '0.0.0.0', PORT: '0' },
    stdio: ['ignore', 'inherit', 'inherit', 'ipc']
  });
  const item = { replicaId, state: 'starting', process: child, port: null, startedAt: null };
  instances.set(replicaId, item);
  child.on('message', message => {
    if (message && message.type === 'ready') { item.state = 'running'; item.port = message.port; item.startedAt = new Date().toISOString(); }
  });
  child.on('exit', (code, signal) => {
    item.state = 'stopped'; item.exitCode = code; item.signal = signal;
    setTimeout(() => { if (instances.get(replicaId) === item) instances.delete(replicaId); }, 30000).unref();
  });
  return item;
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === 'GET' && req.url === '/health') return send(res, 200, { ok: true, name });
    if (req.method === 'GET' && req.url === '/instances') return send(res, 200, { node: name, instances: snapshot() });
    if (req.method === 'POST' && req.url === '/instances') {
      const body = await readJson(req); const item = await launch(body);
      return send(res, 202, { replicaId: item.replicaId, state: item.state, port: item.port });
    }
    const match = req.method === 'DELETE' && req.url.match(/^\/instances\/([^/]+)$/);
    if (match) {
      const id = decodeURIComponent(match[1]); const item = instances.get(id);
      if (!item) return send(res, 404, { error: 'Replica not found' });
      item.state = 'stopping'; item.process.kill('SIGTERM');
      return send(res, 200, { replicaId: id, state: item.state });
    }
    send(res, 404, { error: 'Not found' });
  } catch (error) { send(res, 400, { error: error.message }); }
});

server.listen(port, '0.0.0.0', () => console.log(`Agent ${name} listening on :${port}; controller ${controller}`));
async function heartbeat() {
  try {
    await requestJson(`${controller}/nodes/register`, { method: 'POST', body: { name, url: `http://${process.env.AGENT_ADVERTISE_HOST || os.hostname()}:${port}`, instances: snapshot() } });
  } catch (error) { console.error(`Controller heartbeat failed: ${error.message}`); }
}
heartbeat(); setInterval(heartbeat, 3000).unref();

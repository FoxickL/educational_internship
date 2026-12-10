const crypto = require('node:crypto');
const { http, send, readJson, requestJson } = require('./http');

const port = Number(process.env.CONTROLLER_PORT || 8080);
const defaultReplicas = Math.max(0, Number(process.env.DEFAULT_REPLICAS || 2));
const heartbeatTtl = Number(process.env.NODE_TTL_MS || 10000);
const nodes = new Map();
const replicas = new Map();
let desired = defaultReplicas;
let proxyIndex = 0;

function liveNodes() { return [...nodes.values()].filter(node => Date.now() - node.lastSeen < heartbeatTtl); }
function allInstances() { return [...replicas.values()]; }
function chooseNode() {
  const available = liveNodes();
  // Count controller assignments as well as agent reports. Heartbeats lag behind
  // launches, so using only node.instances can place a whole scale-up on one host.
  const load = node => allInstances().filter(item => item.node === node.name && ['starting', 'running'].includes(item.state)).length;
  available.sort((a, b) => load(a) - load(b));
  return available[0];
}

let reconciling = false;
async function reconcile() {
  if (reconciling) return;
  reconciling = true;
  try {
  const active = allInstances().filter(x => x.state === 'running' || x.state === 'starting');
  for (const item of allInstances().filter(x => x.state === 'running' || x.state === 'starting')) {
    const node = nodes.get(item.node);
    if (!node || Date.now() - node.lastSeen >= heartbeatTtl) { item.state = 'lost'; item.updatedAt = new Date().toISOString(); }
  }
  const healthy = allInstances().filter(x => x.state === 'running' || x.state === 'starting');
  if (healthy.length < desired) {
    for (let i = healthy.length; i < desired; i++) {
      const node = chooseNode(); if (!node) break;
      const replicaId = crypto.randomUUID();
      const record = { replicaId, node: node.name, state: 'starting', createdAt: new Date().toISOString(), startedAt: null, uptimeSeconds: 0 };
      replicas.set(replicaId, record);
      try {
        await requestJson(`${node.url}/instances`, { method: 'POST', body: { replicaId, config: {} } });
      } catch (error) { record.state = 'failed'; record.error = error.message; }
    }
  } else if (healthy.length > desired) {
    const excess = healthy.length - desired;
    for (const item of healthy.slice(-excess)) {
      const node = nodes.get(item.node); item.state = 'stopping';
      if (node) requestJson(`${node.url}/instances/${encodeURIComponent(item.replicaId)}`, { method: 'DELETE' }).catch(() => {});
    }
  }
  } finally { reconciling = false; }
}

async function refreshNodeInstances() {
  for (const node of liveNodes()) {
    try {
      const result = await requestJson(`${node.url}/instances`);
      node.instances = result.data.instances || [];
      for (const instance of node.instances) {
        const record = replicas.get(instance.replicaId);
        if (record) Object.assign(record, { state: instance.state, startedAt: instance.startedAt, uptimeSeconds: instance.uptimeSeconds, port: instance.port });
      }
    } catch { /* heartbeat expiration handles unavailable nodes */ }
  }
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === 'GET' && req.url === '/health') return send(res, 200, { ok: true });
    if (req.method === 'POST' && req.url === '/nodes/register') {
      const body = await readJson(req);
      if (!body.name || !body.url) return send(res, 400, { error: 'name and url are required' });
      const node = nodes.get(body.name) || { name: body.name, instances: [] };
      node.url = body.url.replace(/\/$/, ''); node.lastSeen = Date.now();
      if (Array.isArray(body.instances)) node.instances = body.instances;
      nodes.set(node.name, node);
      return send(res, 200, { registered: true, node: node.name });
    }
    if (req.method === 'GET' && req.url === '/status') {
      await refreshNodeInstances();
      const currentNodes = [...nodes.values()].map(n => ({ name: n.name, url: n.url, state: Date.now() - n.lastSeen < heartbeatTtl ? 'online' : 'offline', lastSeen: new Date(n.lastSeen).toISOString(), instances: n.instances }));
      return send(res, 200, { desiredReplicas: desired, runningReplicas: allInstances().filter(x => x.state === 'running').length, nodes: currentNodes, replicas: allInstances() });
    }
    if (req.method === 'POST' && req.url === '/scale') {
      const body = await readJson(req); const count = Number(body.replicas);
      if (!Number.isInteger(count) || count < 0 || count > 100) return send(res, 400, { error: 'replicas must be an integer from 0 to 100' });
      desired = count; await reconcile(); return send(res, 202, { desiredReplicas: desired });
    }
    if (req.method === 'GET' && req.url.startsWith('/app')) {
      await refreshNodeInstances();
      const targets = allInstances().filter(x => x.state === 'running' && x.port && nodes.has(x.node) && Date.now() - nodes.get(x.node).lastSeen < heartbeatTtl);
      if (!targets.length) return send(res, 503, { error: 'No healthy workload replicas' });
      const target = targets[proxyIndex++ % targets.length]; const node = nodes.get(target.node);
      const agentHost = new URL(node.url).hostname;
      const upstream = `http://${agentHost}:${target.port}${req.url.slice(4) || '/'}`;
      const proxy = require('node:http').request(upstream, { method: req.method }, upstreamRes => { res.writeHead(upstreamRes.statusCode, upstreamRes.headers); upstreamRes.pipe(res); });
      proxy.on('error', () => send(res, 502, { error: 'Workload unavailable' })); proxy.end(); return;
    }
    send(res, 404, { error: 'Not found' });
  } catch (error) { send(res, 500, { error: error.message }); }
});

server.listen(port, '0.0.0.0', () => console.log(`Controller listening on :${port}; desired replicas: ${desired}`));
setInterval(async () => { await refreshNodeInstances(); await reconcile(); }, 2000).unref();

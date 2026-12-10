const { http, send } = require('./http');
const port = Number(process.env.PORT || 0);
const replicaId = process.env.REPLICA_ID || 'local';
const startedAt = new Date().toISOString();
const server = http.createServer((req, res) => {
  if (req.url === '/health') return send(res, 200, { ok: true, replicaId });
  send(res, 200, {
    message: 'Hello from the sample workload', replicaId,
    host: process.env.NODE_NAME || require('node:os').hostname(), startedAt,
    uptimeSeconds: Math.floor(process.uptime()), servedAt: new Date().toISOString()
  });
});
server.listen(port, process.env.HOST || '127.0.0.1', () => {
  if (process.send) process.send({ type: 'ready', port: server.address().port });
});

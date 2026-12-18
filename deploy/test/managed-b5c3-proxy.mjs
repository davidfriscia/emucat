// Local HTTPS ingress only for the B5c.3 Docker Desktop rehearsal.
import { createServer } from 'node:https';
import { request } from 'node:http';
import { readFileSync } from 'node:fs';
import process from 'node:process';

const [cert, key] = process.argv.slice(2).map((path) => readFileSync(path));
const ports = new Map([
  ['app.b5c3.invalid', 35425],
  ['abi2.b5c3.invalid', 35426],
  ['abi3.b5c3.invalid', 35427],
]);
createServer({ cert, key }, (req, res) => {
  const port = ports.get(req.headers.host);
  if (!port) {
    res.writeHead(404).end();
    return;
  }
  const upstream = request(
    { hostname: '127.0.0.1', port, path: req.url, method: req.method, headers: req.headers },
    (response) => {
      res.writeHead(response.statusCode, response.headers);
      response.pipe(res);
    },
  );
  upstream.on('error', () => res.writeHead(502).end());
  req.pipe(upstream);
}).listen(443, '127.0.0.1');

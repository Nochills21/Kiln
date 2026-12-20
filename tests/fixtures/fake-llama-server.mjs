// Stands in for llama.cpp's llama-server in desktop tests: same flags, same
// /health and streaming /v1/chat/completions shapes, bearer-key checked.
import http from 'node:http';

const arg = (name) => process.argv[process.argv.indexOf(name) + 1];
const port = Number(arg('--port'));
const key = arg('--api-key');
if (process.argv.includes('--fail')) {
  console.error('error: failed to load model');
  process.exit(3);
}

http
  .createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${key}`) {
      res.writeHead(401).end();
      return;
    }
    if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"status":"ok"}');
      return;
    }
    if (req.url === '/v1/chat/completions' && req.method === 'POST') {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        const { messages } = JSON.parse(body);
        const last = messages.at(-1).content;
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        for (const piece of ['You said: ', last]) {
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`);
        }
        res.end('data: [DONE]\n\n');
      });
      return;
    }
    res.writeHead(404).end();
  })
  .listen(port, '127.0.0.1');

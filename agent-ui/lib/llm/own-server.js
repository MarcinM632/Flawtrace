// A model on the user's own computer or network (Ollama, LM Studio, llama.cpp). It may read a long task or write a long
// report for more than five minutes; fetch gives up on the headers of an answer after five, and each new try would make
// the model start over. So these servers are asked over plain http(s), with no limit but the one of the signal.
const http = require('http');
const https = require('https');
const net = require('net');
const { hosted, isPrivateIp } = require('../net-guard');

/** True for an address on this computer or in its own network. Never on a hosted deployment, where fetch is guarded. */
function onOwnNetwork(url) {
  if (hosted()) return false;
  let h; try { h = new URL(url).hostname.replace(/^\[|\]$/g, ''); } catch (_) { return false; }
  return net.isIP(h) ? isPrivateIp(h) : !h.includes('.') || /\.(localhost|local|lan|internal|home\.arpa)$/i.test(h);
}

/** POST with the parts of a fetch answer that lib/llm reads: ok, status, headers.get, text(). */
function ask(url, { headers, body, signal }) {
  return new Promise((ok, no) => {
    const u = new URL(url);
    const req = (u.protocol === 'https:' ? https : http).request(u, { method: 'POST', headers: { ...headers, 'content-length': Buffer.byteLength(body) }, signal }, (res) => {
      const parts = [];
      res.on('data', (c) => parts.push(c)); res.on('error', no);
      res.on('end', () => {
        if (!res.complete) return no(new Error('the connection was closed before the end of the answer'));
        const text = Buffer.concat(parts).toString('utf8');
        ok({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, headers: { get: (k) => res.headers[String(k).toLowerCase()] || null }, text: async () => text });
      });
    });
    req.on('error', no); req.end(body);
  });
}

module.exports = { ask, onOwnNetwork };

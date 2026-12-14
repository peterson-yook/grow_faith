// Shared storage for the tracker, kept in one Redis hash.
// Works with Upstash's REST variables (any prefix) or a plain REDIS_URL (redis:// or rediss://).
// GET  /api/db?v=N  -> {v, docs:{path:data}} or {v, same:true} when nothing changed
// POST /api/db      -> {op:'set'|'update'|'delete', path, data}
const net = require('net'), tls = require('tls');
const env = process.env;
const pick = suffixes => { for (const sfx of suffixes) for (const k of Object.keys(env)) if (k.endsWith(sfx) && env[k]) return env[k]; return ''; };
const REST_URL = pick(['KV_REST_API_URL', 'UPSTASH_REDIS_REST_URL']);
const REST_TOKEN = pick(['KV_REST_API_TOKEN', 'UPSTASH_REDIS_REST_TOKEN']);
const TCP_URL = [env.REDIS_URL, env.KV_URL, pick(['REDIS_URL', 'KV_URL'])].find(u => u && /^rediss?:\/\//.test(u)) || '';
const H = 'bpt:docs', V = 'bpt:ver', SH = 'bpt:shots';
const SHOT_ID = /^[A-Za-z0-9_-]{1,64}$/;
const PATH = /^(people|logs|cheers|teams|assign|config|reports)\/[A-Za-z0-9_-]{1,64}$/;

async function restPipeline(cmds) {
  const r = await fetch(REST_URL.replace(/\/$/, '') + '/pipeline', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + REST_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmds),
  });
  if (!r.ok) throw new Error('redis ' + r.status);
  const out = await r.json();
  for (const x of out) if (x.error) throw new Error(x.error);
  return out.map(x => x.result);
}

// Minimal RESP client for REDIS_URL, one short connection per request.
function tcpPipeline(cmds) {
  return new Promise((resolve, reject) => {
    const u = new URL(TCP_URL);
    const pre = [];
    if (u.password) pre.push(u.username && u.username !== 'default' ? ['AUTH', decodeURIComponent(u.username), decodeURIComponent(u.password)] : ['AUTH', decodeURIComponent(u.password)]);
    const db = (u.pathname || '').replace('/', '');
    if (db) pre.push(['SELECT', db]);
    const all = pre.concat(cmds);
    const enc = c => '*' + c.length + '\r\n' + c.map(a => { const b = Buffer.from(String(a)); return '$' + b.length + '\r\n' + b.toString('binary') + '\r\n'; }).join('');
    const opts = { host: u.hostname, port: Number(u.port) || 6379 };
    const sock = u.protocol === 'rediss:' ? tls.connect({ ...opts, servername: u.hostname }) : net.connect(opts);
    let buf = Buffer.alloc(0); const res = []; let done = false;
    const finish = (e) => { if (done) return; done = true; sock.destroy(); e ? reject(e) : resolve(res.slice(pre.length)); };
    sock.setTimeout(8000, () => finish(new Error('timeout')));
    sock.on('error', finish);
    sock.on(u.protocol === 'rediss:' ? 'secureConnect' : 'connect', () => sock.write(Buffer.from(all.map(enc).join(''), 'binary')));
    const parse = (i) => {
      if (i >= buf.length) return null;
      const end = buf.indexOf('\r\n', i); if (end < 0) return null;
      const t = String.fromCharCode(buf[i]), line = buf.toString('utf8', i + 1, end);
      if (t === '+') return [line, end + 2];
      if (t === '-') return [new Error(line), end + 2];
      if (t === ':') return [Number(line), end + 2];
      if (t === '$') { const n = Number(line); if (n < 0) return [null, end + 2]; if (buf.length < end + 2 + n + 2) return null; return [buf.toString('utf8', end + 2, end + 2 + n), end + 4 + n]; }
      if (t === '*') { const n = Number(line); if (n < 0) return [null, end + 2]; const arr = []; let j = end + 2; for (let k = 0; k < n; k++) { const r = parse(j); if (!r) return null; arr.push(r[0]); j = r[1]; } return [arr, j]; }
      throw new Error('bad reply');
    };
    sock.on('data', d => {
      buf = Buffer.concat([buf, d]);
      try {
        let r; while (res.length < all.length && (r = parse(0))) { buf = buf.subarray(r[1]); if (r[0] instanceof Error) return finish(r[0]); res.push(r[0]); }
        if (res.length === all.length) finish();
      } catch (e) { finish(e); }
    });
  });
}

const redis = cmds => (REST_URL && REST_TOKEN) ? restPipeline(cmds) : tcpPipeline(cmds);

function merge(a, b) {
  for (const k of Object.keys(b)) {
    const v = b[k];
    if (v && typeof v === 'object' && !Array.isArray(v) && a[k] && typeof a[k] === 'object' && !Array.isArray(a[k])) merge(a[k], v);
    else a[k] = v;
  }
  return a;
}

async function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') return JSON.parse(req.body);
  let s = '';
  for await (const c of req) { s += c; if (s.length > 700000) throw new Error('too big'); }
  return JSON.parse(s || '{}');
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!(REST_URL && REST_TOKEN) && !TCP_URL) return res.status(500).json({ code: 'not_configured', seen: Object.keys(env).filter(k => /REDIS|KV|UPSTASH/i.test(k)) });
  try {
    if (req.method === 'GET' && req.query && req.query.shot) {
      const id = String(req.query.shot);
      if (!SHOT_ID.test(id)) return res.status(400).json({ code: 'invalid_argument' });
      const [img] = await redis([['HGET', SH, id]]);
      return res.json({ img: img || null });
    }
    if (req.method === 'GET') {
      const known = String((req.query && req.query.v) || '');
      const [v] = await redis([['GET', V]]);
      const ver = String(v || 0);
      if (known && known === ver) return res.json({ v: ver, same: true });
      const [all, v2] = await redis([['HGETALL', H], ['GET', V]]);
      const docs = {};
      for (let i = 0; i + 1 < (all || []).length; i += 2) {
        try { docs[all[i]] = JSON.parse(all[i + 1]); } catch (e) {}
      }
      return res.json({ v: String(v2 || 0), docs });
    }
    if (req.method === 'POST') {
      const { op, path, data, id, img } = await readBody(req);
      if (op === 'shot' || op === 'delshot') {
        if (!SHOT_ID.test(String(id || ''))) return res.status(400).json({ code: 'invalid_argument' });
        if (op === 'delshot') { await redis([['HDEL', SH, id]]); return res.json({ ok: true }); }
        if (typeof img !== 'string' || !/^data:image\/(jpeg|png|webp);base64,/.test(img)) return res.status(400).json({ code: 'invalid_argument' });
        if (img.length > 600000) return res.status(400).json({ code: 'quota_exceeded' });
        await redis([['HSET', SH, id, img]]);
        return res.json({ ok: true });
      }
      if (!PATH.test(String(path || ''))) return res.status(400).json({ code: 'invalid_argument' });
      if (op === 'delete') {
        await redis([['HDEL', H, path], ['INCR', V]]);
        return res.json({ ok: true });
      }
      if (!data || typeof data !== 'object' || Array.isArray(data)) return res.status(400).json({ code: 'invalid_argument' });
      let doc = data;
      if (op === 'update') {
        const [cur] = await redis([['HGET', H, path]]);
        if (!cur) return res.status(400).json({ code: 'invalid_argument' });
        doc = merge(JSON.parse(cur), data);
      } else if (op !== 'set') return res.status(400).json({ code: 'invalid_argument' });
      const s = JSON.stringify(doc);
      if (s.length > 90000) return res.status(400).json({ code: 'quota_exceeded' });
      await redis([['HSET', H, path, s], ['INCR', V]]);
      return res.json({ ok: true, data: doc });
    }
    res.status(405).end();
  } catch (e) {
    res.status(500).json({ code: 'server_error' });
  }
};

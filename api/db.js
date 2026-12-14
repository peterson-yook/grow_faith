// Shared storage for the tracker, kept in one Redis hash (Upstash, free tier).
// GET  /api/db?v=N  -> {v, docs:{path:data}} or {v, same:true} when nothing changed
// POST /api/db      -> {op:'set'|'update'|'delete', path, data}
const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const H = 'bpt:docs', V = 'bpt:ver';
const PATH = /^(people|logs|cheers|teams|assign|config)\/[A-Za-z0-9_-]{1,64}$/;

async function redis(cmds) {
  const r = await fetch(URL_ + '/pipeline', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmds),
  });
  if (!r.ok) throw new Error('redis ' + r.status);
  const out = await r.json();
  for (const x of out) if (x.error) throw new Error(x.error);
  return out.map(x => x.result);
}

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
  for await (const c of req) { s += c; if (s.length > 100000) throw new Error('too big'); }
  return JSON.parse(s || '{}');
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!URL_ || !TOKEN) return res.status(500).json({ code: 'not_configured' });
  try {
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
      const { op, path, data } = await readBody(req);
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

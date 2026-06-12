// OpenGlobe scoreboard API — zero-dependency Node HTTP server.
// Persists to a JSON file; sits behind nginx at /api/.
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = 3017;
const DATA_DIR = process.env.OPENGLOBE_DATA || '/var/lib/openglobe';
const DATA_FILE = path.join(DATA_DIR, 'scores.json');

const MODES = new Set(['classic', 'daily', 'streak', 'time', 'states', 'iq']);
const MAX_SCORES = 50000; // hard cap on stored rows
const NAME_RE = /^[\p{L}\p{N} _.\-]{1,20}$/u;

let scores = [];
try {
  scores = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
} catch {
  scores = [];
}

let saveQueued = false;
function save() {
  if (saveQueued) return;
  saveQueued = true;
  setTimeout(() => {
    saveQueued = false;
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = DATA_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(scores));
    fs.renameSync(tmp, DATA_FILE);
  }, 250);
}

// Naive per-IP rate limit: 12 submissions per hour.
const submissions = new Map();
function rateLimited(ip) {
  const now = Date.now();
  const recent = (submissions.get(ip) || []).filter((t) => now - t < 3600_000);
  if (recent.length >= 12) return true;
  recent.push(now);
  submissions.set(ip, recent);
  if (submissions.size > 5000) submissions.clear(); // crude memory guard
  return false;
}

function todayKey() {
  return new Date().toISOString().slice(0, 10);
}

function json(res, code, body) {
  const data = JSON.stringify(body);
  res.writeHead(code, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
  });
  res.end(data);
}

function rankFor(mode, score, date) {
  const pool = scores.filter(
    (s) => s.mode === mode && (mode !== 'daily' || s.date === date),
  );
  const rank = pool.filter((s) => s.score > score).length + 1;
  return { rank, total: pool.length };
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const ip = req.headers['x-real-ip'] || req.socket.remoteAddress;

  if (req.method === 'GET' && url.pathname === '/api/scores') {
    const mode = url.searchParams.get('mode') || 'classic';
    if (!MODES.has(mode)) return json(res, 400, { error: 'bad mode' });
    const limit = Math.min(50, Math.max(1, +url.searchParams.get('limit') || 10));
    const date = url.searchParams.get('date') || todayKey();
    let pool = scores.filter((s) => s.mode === mode);
    if (mode === 'daily') pool = pool.filter((s) => s.date === date);
    pool.sort((a, b) => b.score - a.score || a.ts - b.ts);
    return json(res, 200, {
      total: pool.length,
      scores: pool.slice(0, limit).map(({ name, score, date: d, meta }) => ({
        name, score, date: d, meta,
      })),
    });
  }

  if (req.method === 'GET' && url.pathname === '/api/stats') {
    const byMode = {};
    for (const s of scores) byMode[s.mode] = (byMode[s.mode] || 0) + 1;
    return json(res, 200, { totalSubmissions: scores.length, byMode });
  }

  if (req.method === 'POST' && url.pathname === '/api/scores') {
    let body = '';
    req.on('data', (c) => {
      body += c;
      if (body.length > 2000) req.destroy();
    });
    req.on('end', () => {
      if (rateLimited(ip)) return json(res, 429, { error: 'slow down' });
      let p;
      try {
        p = JSON.parse(body);
      } catch {
        return json(res, 400, { error: 'bad json' });
      }
      const name = String(p.name ?? '').trim();
      const mode = String(p.mode ?? '');
      const score = Math.round(+p.score);
      if (!NAME_RE.test(name)) return json(res, 400, { error: 'bad name' });
      if (!MODES.has(mode)) return json(res, 400, { error: 'bad mode' });
      if (!Number.isFinite(score) || score < 0 || score > 100000) {
        return json(res, 400, { error: 'bad score' });
      }
      const meta = {};
      if (Number.isFinite(+p.meta?.iq)) meta.iq = Math.round(+p.meta.iq);
      if (Number.isFinite(+p.meta?.streak)) meta.streak = Math.round(+p.meta.streak);
      if (Number.isFinite(+p.meta?.points)) meta.points = Math.round(+p.meta.points);
      if (typeof p.meta?.difficulty === 'string') {
        meta.difficulty = p.meta.difficulty.slice(0, 10);
      }

      const entry = { name, mode, score, meta, date: todayKey(), ts: Date.now() };
      scores.push(entry);
      if (scores.length > MAX_SCORES) {
        scores.sort((a, b) => b.score - a.score);
        scores.length = MAX_SCORES;
      }
      save();
      return json(res, 200, rankFor(mode, score, entry.date));
    });
    return;
  }

  json(res, 404, { error: 'not found' });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`openglobe api on ${PORT}, ${scores.length} scores loaded`);
});

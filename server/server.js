// OpenGlobe scoreboard API — zero-dependency Node HTTP server.
// Persists to a JSON file; sits behind nginx at /api/.
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = 3017;
const DATA_DIR = process.env.OPENGLOBE_DATA || '/var/lib/openglobe';
const DATA_FILE = path.join(DATA_DIR, 'scores.json');

const CHALLENGE_FILE = path.join(DATA_DIR, 'challenges.json');

const MODES = new Set(['classic', 'daily', 'streak', 'time', 'states', 'iq']);
const MAX_SCORES = 50000; // hard cap on stored rows
const MAX_CHALLENGES = 20000;
const NAME_RE = /^[\p{L}\p{N} _.\-]{1,20}$/u;

function loadJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}
let scores = loadJson(DATA_FILE, []);
let challenges = loadJson(CHALLENGE_FILE, {});

const saveQueue = new Set();
function persist(file, getData) {
  if (saveQueue.has(file)) return;
  saveQueue.add(file);
  setTimeout(() => {
    saveQueue.delete(file);
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(getData()));
    fs.renameSync(tmp, file);
  }, 250);
}
const save = () => persist(DATA_FILE, () => scores);
const saveChallenges = () => persist(CHALLENGE_FILE, () => challenges);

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
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
  res.end(data);
}

function readBody(req, res, cb) {
  let body = '';
  req.on('data', (c) => {
    body += c;
    if (body.length > 8000) req.destroy();
  });
  req.on('end', () => {
    let parsed;
    try {
      parsed = JSON.parse(body);
    } catch {
      return json(res, 400, { error: 'bad json' });
    }
    cb(parsed);
  });
}

// Challenge helpers ──────────────────────────────────────────────
function newChallengeId() {
  let id;
  do {
    id = Math.random().toString(36).slice(2, 8);
  } while (challenges[id]);
  return id;
}

function validRounds(rounds) {
  if (!Array.isArray(rounds) || rounds.length < 3 || rounds.length > 15) return null;
  const out = [];
  for (const r of rounds) {
    const name = String(r?.name ?? '').slice(0, 60).trim();
    const country = String(r?.country ?? '').slice(0, 60);
    const cat = String(r?.cat ?? 'city').slice(0, 12);
    const region = String(r?.region ?? '').slice(0, 30);
    const lat = +r?.lat;
    const lon = +r?.lon;
    if (
      !name ||
      !Number.isFinite(lat) || Math.abs(lat) > 90 ||
      !Number.isFinite(lon) || Math.abs(lon) > 180
    ) {
      return null;
    }
    out.push({ name, country, lat, lon, cat, region });
  }
  return out;
}

function pruneChallenges() {
  const ids = Object.keys(challenges);
  if (ids.length <= MAX_CHALLENGES) return;
  ids
    .sort((a, b) => challenges[a].ts - challenges[b].ts)
    .slice(0, ids.length - MAX_CHALLENGES)
    .forEach((id) => delete challenges[id]);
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

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    });
    return res.end();
  }

  // ── challenges ──────────────────────────────────────────────
  const chMatch = url.pathname.match(/^\/api\/challenges(?:\/([a-z0-9]{4,10}))?(\/attempts)?$/);
  if (chMatch) {
    const [, id, wantsAttempts] = chMatch;

    if (req.method === 'POST' && !id) {
      return readBody(req, res, (p) => {
        if (rateLimited(ip)) return json(res, 429, { error: 'slow down' });
        const name = String(p.name ?? '').trim();
        const mode = String(p.mode ?? '');
        const difficulty = ['easy', 'normal', 'hard'].includes(p.difficulty)
          ? p.difficulty : 'normal';
        const score = Math.round(+p.score);
        const rounds = validRounds(p.rounds);
        if (!NAME_RE.test(name)) return json(res, 400, { error: 'bad name' });
        if (!MODES.has(mode)) return json(res, 400, { error: 'bad mode' });
        if (!Number.isFinite(score) || score < 0 || score > 100000) {
          return json(res, 400, { error: 'bad score' });
        }
        if (!rounds) return json(res, 400, { error: 'bad rounds' });
        const newId = newChallengeId();
        challenges[newId] = {
          id: newId,
          mode,
          difficulty,
          rounds,
          creator: { name, score },
          attempts: [],
          ts: Date.now(),
        };
        pruneChallenges();
        saveChallenges();
        return json(res, 200, { id: newId });
      });
    }

    if (!id || !challenges[id]) return json(res, 404, { error: 'not found' });
    const ch = challenges[id];

    if (req.method === 'GET' && !wantsAttempts) {
      return json(res, 200, ch);
    }

    if (req.method === 'POST' && wantsAttempts) {
      return readBody(req, res, (p) => {
        if (rateLimited(ip)) return json(res, 429, { error: 'slow down' });
        const name = String(p.name ?? '').trim() || 'Anonymous';
        const score = Math.round(+p.score);
        if (!NAME_RE.test(name)) return json(res, 400, { error: 'bad name' });
        if (!Number.isFinite(score) || score < 0 || score > 100000) {
          return json(res, 400, { error: 'bad score' });
        }
        ch.attempts.push({ name, score, ts: Date.now() });
        if (ch.attempts.length > 200) ch.attempts.length = 200;
        saveChallenges();
        const standings = [
          { name: ch.creator.name, score: ch.creator.score, creator: true },
          ...ch.attempts,
        ].sort((a, b) => b.score - a.score);
        return json(res, 200, { standings: standings.slice(0, 20) });
      });
    }

    return json(res, 405, { error: 'method not allowed' });
  }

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

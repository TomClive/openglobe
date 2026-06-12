// Scoreboard API client. Fails soft: a static/local copy of the game with no
// backend just hides leaderboard features.

// Local dev copies have no /api — talk to production so features still work.
const API =
  location.hostname === 'localhost' || location.hostname === '127.0.0.1'
    ? 'https://openglobe.tomlikesrobots.com'
    : '';

export async function fetchScores(mode, limit = 10) {
  const r = await fetch(`${API}/api/scores?mode=${encodeURIComponent(mode)}&limit=${limit}`);
  if (!r.ok) throw new Error('api unavailable');
  return r.json();
}

export async function createChallenge(payload) {
  const r = await fetch(`${API}/api/challenges`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!r.ok) throw new Error('create failed');
  return r.json(); // { id }
}

export async function fetchChallenge(id) {
  const r = await fetch(`${API}/api/challenges/${encodeURIComponent(id)}`);
  if (!r.ok) throw new Error('challenge not found');
  return r.json();
}

export async function submitAttempt(id, { name, score }) {
  const r = await fetch(`${API}/api/challenges/${encodeURIComponent(id)}/attempts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, score }),
  });
  if (!r.ok) throw new Error('attempt failed');
  return r.json(); // { standings }
}

export async function submitScore({ name, mode, score, meta }) {
  const r = await fetch(`${API}/api/scores`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, mode, score, meta }),
  });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'submit failed');
  return r.json(); // { rank, total }
}

export function getPlayerName() {
  return localStorage.getItem('openglobe.playerName') || '';
}

export function setPlayerName(name) {
  localStorage.setItem('openglobe.playerName', name);
}

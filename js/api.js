// Scoreboard API client. Fails soft: a static/local copy of the game with no
// backend just hides leaderboard features.

export async function fetchScores(mode, limit = 10) {
  const r = await fetch(`/api/scores?mode=${encodeURIComponent(mode)}&limit=${limit}`);
  if (!r.ok) throw new Error('api unavailable');
  return r.json();
}

export async function submitScore({ name, mode, score, meta }) {
  const r = await fetch('/api/scores', {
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

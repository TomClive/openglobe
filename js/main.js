import { createGlobe } from './globe.js';
import { Game, MODES, todayKey, ratingFor, emojiFor, iqFor, STREAK_THRESHOLD_KM } from './game.js';
import { CATEGORY_LABELS } from './locations.js';
import { drawCertificate, copyText, SITE_URL } from './share.js';
import {
  fetchScores, submitScore, getPlayerName, setPlayerName,
  createChallenge, fetchChallenge, submitAttempt,
} from './api.js';
import { loadStatePolygons } from './geo.js';

const track = (name, params) => {
  if (typeof gtag === 'function') gtag('event', name, params);
};

const $ = (id) => document.getElementById(id);
const screens = {
  home: $('screen-home'),
  game: $('screen-game'),
  result: $('screen-result'),
  end: $('screen-end'),
  cert: $('screen-cert'),
  board: $('screen-board'),
  challenge: $('screen-challenge'),
};

function show(name) {
  for (const [key, el] of Object.entries(screens)) {
    el.classList.toggle('hidden', key !== name);
  }
}

// ── persistent stats ──────────────────────────────────────────────
const STATS_KEY = 'openglobe.stats';

function loadStats() {
  try {
    return JSON.parse(localStorage.getItem(STATS_KEY)) ?? {};
  } catch {
    return {};
  }
}
function saveStats(stats) {
  localStorage.setItem(STATS_KEY, JSON.stringify(stats));
}

function dailyStreakCount(stats) {
  const days = Object.keys(stats.daily ?? {}).sort();
  if (!days.length) return 0;
  let streak = 0;
  const cursor = new Date();
  // Today counts if played; otherwise streak is measured up to yesterday.
  if (!stats.daily[todayKey()]) cursor.setDate(cursor.getDate() - 1);
  for (;;) {
    const m = String(cursor.getMonth() + 1).padStart(2, '0');
    const d = String(cursor.getDate()).padStart(2, '0');
    const key = `${cursor.getFullYear()}-${m}-${d}`;
    if (!stats.daily?.[key]) break;
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}

function renderHomeStats() {
  const s = loadStats();
  const items = [
    ['Games', s.gamesPlayed ?? 0],
    ['Best Classic', s.bestClassic ?? '—'],
    ['Best Streak', s.bestStreak ?? '—'],
    ['World IQ', s.bestIQ ?? '—'],
    ['Daily streak', `${dailyStreakCount(s)}🔥`],
  ];
  $('home-stats').innerHTML = items
    .map(([label, val]) => `<div class="stat"><b>${val}</b><span>${label}</span></div>`)
    .join('');
  const dailyCard = document.querySelector('.mode-card[data-mode="daily"]');
  dailyCard.classList.toggle('done', Boolean(s.daily?.[todayKey()]));
}

// ── menu option state ─────────────────────────────────────────────
let difficulty = 'normal';
let categories = ['capital', 'city', 'landmark', 'nature', 'island'];

document.querySelectorAll('#difficulty-seg button').forEach((btn) => {
  btn.addEventListener('click', () => {
    document
      .querySelectorAll('#difficulty-seg button')
      .forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    difficulty = btn.dataset.diff;
  });
});

document.querySelectorAll('#category-seg button').forEach((btn) => {
  btn.addEventListener('click', () => {
    btn.classList.toggle('active');
    const active = [...document.querySelectorAll('#category-seg button.active')];
    if (!active.length) {
      btn.classList.add('active'); // never allow zero categories
      return;
    }
    categories = active.map((b) => b.dataset.cat);
  });
});

// ── game flow ─────────────────────────────────────────────────────
let globe;
let game = null;
let pendingGuess = null;
let lastMode = 'classic';
let timerHandle = null;
let timeLeft = 0;

function startGame(mode, presetRounds = null, opts = {}) {
  lastMode = mode;
  if (!presetRounds) currentChallenge = null;
  const gameDifficulty = opts.difficulty ?? difficulty;
  game = new Game({ mode, difficulty: gameDifficulty, categories, presetRounds });
  pendingGuess = null;

  globe.setBorders(false);
  globe.setStateBorders(false);
  globe.autoRotate = false;
  globe.clearMarkers();

  track('game_start', { mode, difficulty: game.difficulty });
  $('hud-streak').classList.toggle('hidden', mode !== 'streak');
  $('hud-timer').classList.toggle('hidden', mode !== 'time');
  // The IQ exam is lifeline-free — it's a *certified* instrument.
  $('btn-hint').classList.toggle('hidden', mode === 'iq');
  $('btn-borders').classList.toggle('hidden', mode === 'iq');
  if (mode === 'time') startTimer(MODES.time.seconds);
  if (mode === 'states') globe.focusOn(39.8, -98.6, { distance: 2.4 });

  show('game');
  startRound();
}

function startTimer(seconds) {
  timeLeft = seconds;
  renderTimer();
  clearInterval(timerHandle);
  timerHandle = setInterval(() => {
    timeLeft -= 1;
    renderTimer();
    if (timeLeft <= 0) {
      clearInterval(timerHandle);
      game.over = true;
      endGame();
    }
  }, 1000);
}

function renderTimer() {
  const el = $('hud-timer');
  const m = Math.floor(Math.max(0, timeLeft) / 60);
  const s = String(Math.max(0, timeLeft) % 60).padStart(2, '0');
  el.textContent = `${m}:${s}`;
  el.classList.toggle('low', timeLeft <= 15);
}

function startRound() {
  pendingGuess = null;
  globe.clearMarkers();
  globe.setBorders(false);
  globe.setStateBorders(false);
  globe.pickEnabled = true;
  $('globe-canvas').classList.add('picking');

  const loc = game.current;
  $('target-name').textContent = loc.name;
  $('target-category').textContent = CATEGORY_LABELS[loc.cat];
  $('hint-region').textContent = '';
  $('hint-region').classList.add('hidden');
  $('btn-hint').disabled = false;
  $('btn-borders').disabled = false;

  const progress =
    game.mode === 'streak' ? `Round ${game.round + 1}`
    : game.mode === 'time' ? `Pins: ${game.results.length}`
    : `Round ${game.round + 1} / ${game.totalRounds}`;
  $('hud-progress').textContent = progress;
  $('hud-score').textContent = `${game.score.toLocaleString()} pts`;
  if (game.mode === 'streak') $('hud-streak').textContent = `🔥 ${game.streak}`;

  const btn = $('btn-confirm');
  btn.disabled = true;
  btn.textContent = 'Place a pin on the globe';
}

function onPick(lat, lon) {
  pendingGuess = { lat, lon };
  globe.clearMarkers();
  globe.addPin(lat, lon, 0xffffff);
  const btn = $('btn-confirm');
  btn.disabled = false;
  btn.textContent = 'Confirm guess';
}

function confirmGuess() {
  if (!pendingGuess || !game) return;
  globe.pickEnabled = false;
  $('globe-canvas').classList.remove('picking');

  const result = game.submitGuess(pendingGuess.lat, pendingGuess.lon);
  const loc = result.location;

  globe.clearMarkers();
  globe.addPin(pendingGuess.lat, pendingGuess.lon, 0xf87171);
  globe.addPin(loc.lat, loc.lon, 0x4ade80, { pulse: true });
  globe.drawArc(pendingGuess.lat, pendingGuess.lon, loc.lat, loc.lon);
  globe.focusBetween(pendingGuess.lat, pendingGuess.lon, loc.lat, loc.lon);

  // Time attack keeps the pace up: short reveal, then auto-advance.
  if (game.mode === 'time') {
    $('hud-score').textContent = `${game.score.toLocaleString()} pts`;
    setTimeout(() => {
      if (!game || game.over) return;
      game.nextRound();
      startRound();
    }, 1700);
    return;
  }

  const km = Math.round(result.distanceKm).toLocaleString();
  const used = [];
  if (result.difficultyMultiplier > 1) {
    used.push(`${Math.round((result.difficultyMultiplier - 1) * 100)}% hard bonus`);
  } else if (result.difficultyMultiplier < 1) {
    used.push(`${Math.round((1 - result.difficultyMultiplier) * 100)}% easy penalty`);
  }
  if (result.lifelinesUsed.continent) used.push('continent');
  if (result.lifelinesUsed.borders) used.push('borders');
  $('result-rating').textContent = ratingFor(result.distanceKm, game.decay);
  $('result-detail').textContent = result.inside
    ? `You landed inside ${loc.name}. That's all it takes.`
    : loc.cat === 'state'
      ? `You were ${km} km outside the ${loc.name} border.`
      : `${loc.name} is in ${loc.country}. You were ${km} km away.`;
  $('result-points').textContent =
    `+${result.points.toLocaleString()} pts${used.length ? ` (${used.join(' + ')} lifeline)` : ''}`;
  $('distance-fill').style.width = '0';
  requestAnimationFrame(() => {
    const pct = Math.min(100, (result.distanceKm / (game.decay * 4)) * 100);
    $('distance-fill').style.width = `${Math.max(3, pct)}%`;
  });

  const failedStreak = game.mode === 'streak' && game.over;
  $('btn-next').textContent = failedStreak ? 'See results' : 'Next';
  show('result');
}

function nextRound() {
  if (game.mode !== 'streak') game.nextRound();
  else if (!game.over) game.round += 1;

  if (game.over) {
    endGame();
  } else {
    show('game');
    startRound();
  }
}

let shareText = null;
let lastCert = null;
let lastSubmission = null;
let currentChallenge = null; // the challenge doc being played, if any

function endGame() {
  clearInterval(timerHandle);
  globe.pickEnabled = false;
  $('globe-canvas').classList.remove('picking');

  const stats = loadStats();
  stats.gamesPlayed = (stats.gamesPlayed ?? 0) + 1;
  shareText = null;
  lastCert = null;

  let title = 'Game over';
  let summary = '';
  if (game.mode === 'classic') {
    title = `${game.score.toLocaleString()} points`;
    summary = `${game.results.length} rounds · ${game.difficulty} difficulty`;
    if (game.score > (stats.bestClassic ?? 0)) {
      stats.bestClassic = game.score;
      summary += ' · 🏆 New personal best!';
    }
  } else if (game.mode === 'daily') {
    title = `Daily Challenge: ${game.score.toLocaleString()} pts`;
    const emojis = game.results.map((r) => emojiFor(r.distanceKm)).join('');
    summary = emojis;
    stats.daily = stats.daily ?? {};
    stats.daily[todayKey()] = { score: game.score, emojis };
    shareText = `🌍 OpenGlobe Daily ${todayKey()}\n${emojis}\n${game.score.toLocaleString()} pts\n${SITE_URL}`;
  } else if (game.mode === 'states') {
    title = `${game.score.toLocaleString()} points`;
    summary = `${game.results.length} states pinned 🇺🇸`;
    if (game.score > (stats.bestStates ?? 0)) {
      stats.bestStates = game.score;
      summary += ' · 🏆 New personal best!';
    }
  } else if (game.mode === 'iq') {
    const { iq, title: iqTitle } = iqFor(game.score, game.results.length);
    const emojis = game.results.map((r) => emojiFor(r.distanceKm, game.decay)).join('');
    title = `🧠 World IQ: ${iq}`;
    summary = `“${iqTitle}” · ${game.score.toLocaleString()} pts`;
    if (iq > (stats.bestIQ ?? 0)) {
      stats.bestIQ = iq;
      summary += ' · 🏆 New personal best!';
    }
    shareText = `🧠 My World IQ is ${iq} — “${iqTitle}”\n${emojis}\nMeasure yours: ${SITE_URL}`;
    lastCert = { iq, title: iqTitle, emojis, score: game.score };
  } else if (game.mode === 'streak') {
    title = `Streak: ${game.streak}`;
    const last = game.results[game.results.length - 1];
    summary = last
      ? `Ended at ${last.location.name} — ${Math.round(last.distanceKm).toLocaleString()} km off (limit ${STREAK_THRESHOLD_KM.toLocaleString()} km)`
      : '';
    if (game.streak > (stats.bestStreak ?? 0)) {
      stats.bestStreak = game.streak;
      summary += ' · 🏆 New best streak!';
    }
  } else if (game.mode === 'time') {
    title = `${game.score.toLocaleString()} points`;
    summary = `${game.results.length} locations pinned in ${MODES.time.seconds} seconds`;
    if (game.score > (stats.bestTime ?? 0)) {
      stats.bestTime = game.score;
      summary += ' · 🏆 New personal best!';
    }
  }
  saveStats(stats);

  $('end-title').textContent = title;
  $('end-summary').textContent = summary;
  $('end-rounds').innerHTML = game.results
    .map(
      (r) => `
      <div class="end-round">
        <span class="er-name">${emojiFor(r.distanceKm, game.decay)} ${r.location.name}</span>
        <span class="er-dist">${Math.round(r.distanceKm).toLocaleString()} km</span>
        <span class="er-pts">+${r.points.toLocaleString()}</span>
      </div>`,
    )
    .join('');

  track('game_end', { mode: game.mode, score: game.score, rounds: game.results.length });

  // Leaderboard submission: streak ranks by streak length, IQ carries the IQ.
  lastSubmission = null;
  if (game.results.length) {
    const meta = { difficulty: game.difficulty };
    let sScore = game.score;
    if (game.mode === 'streak') {
      sScore = game.streak;
      meta.points = game.score;
    }
    if (game.mode === 'iq' && lastCert) meta.iq = lastCert.iq;
    lastSubmission = { mode: game.mode, score: sScore, meta };
  }
  $('player-name').value = getPlayerName();
  $('submit-row').classList.toggle('hidden', !lastSubmission);
  $('submit-result').classList.add('hidden');
  $('btn-submit-score').disabled = false;
  $('btn-share').classList.toggle('hidden', !shareText);
  $('btn-share').textContent = lastCert ? '🎓 Get certificate' : '📋 Share';
  $('btn-again').classList.toggle('hidden', game.mode === 'daily');

  // Challenge wrap-up: report the attempt and show the standings.
  const standingsEl = $('challenge-standings');
  standingsEl.classList.add('hidden');
  const challengeable =
    !currentChallenge &&
    ['classic', 'states', 'iq'].includes(game.mode) &&
    game.results.length >= 3;
  const challengeBtn = $('btn-challenge');
  challengeBtn.classList.toggle('hidden', !challengeable && !currentChallenge);
  challengeBtn.textContent = currentChallenge ? '⚔️ Re-share challenge' : '⚔️ Challenge friends';
  challengeBtn.disabled = false;
  if (currentChallenge) {
    const myScore = game.score;
    const them = currentChallenge.creator;
    const headline =
      myScore > them.score ? `🏆 You beat ${them.name}!`
      : myScore === them.score ? `🤝 Dead heat with ${them.name}!`
      : `😤 ${them.name} holds the crown`;
    standingsEl.innerHTML =
      `<div class="ch-headline">${headline}</div>` +
      `<div class="ch-row me"><span>You</span><span class="br-score">${myScore.toLocaleString()}</span></div>` +
      `<div class="ch-row"><span>${them.name.replace(/</g, '&lt;')} (challenger)</span><span class="br-score">${them.score.toLocaleString()}</span></div>`;
    standingsEl.classList.remove('hidden');
    track('challenge_complete', { won: myScore > them.score });
    submitAttempt(currentChallenge.id, {
      name: getPlayerName() || 'Anonymous',
      score: myScore,
    })
      .then(({ standings }) => {
        const rows = standings
          .slice(0, 8)
          .map(
            (s) => `
            <div class="ch-row${s.creator ? '' : s.name === (getPlayerName() || 'Anonymous') ? ' me' : ''}">
              <span>${s.name.replace(/</g, '&lt;')}${s.creator ? ' ⚔️' : ''}</span>
              <span class="br-score">${s.score.toLocaleString()}</span>
            </div>`,
          )
          .join('');
        standingsEl.innerHTML = `<div class="ch-headline">${headline}</div>` + rows;
      })
      .catch(() => {});
  }
  show('end');
}

async function shareChallenge() {
  const btn = $('btn-challenge');
  try {
    let id = currentChallenge?.id;
    if (!id) {
      btn.disabled = true;
      const res = await createChallenge({
        name: getPlayerName() || 'Anonymous',
        mode: lastMode,
        difficulty: game?.difficulty ?? difficulty,
        score: game?.score ?? 0,
        rounds: (game?.results ?? []).map((r) => r.location),
      });
      id = res.id;
      track('challenge_create', { mode: lastMode });
    }
    const url = `${SITE_URL}/c/${id}`;
    const label = MODES[lastMode]?.label ?? lastMode;
    copyText(
      `⚔️ I scored ${(game?.score ?? 0).toLocaleString()} in OpenGlobe ${label}. Same locations, beat me if you can: ${url}`,
      () => (btn.textContent = '✅ Link copied!'),
      () => (btn.textContent = url),
    );
  } catch {
    btn.textContent = '⚠️ Failed — retry?';
  }
  btn.disabled = false;
  setTimeout(() => {
    btn.textContent = currentChallenge ? '⚔️ Re-share challenge' : '⚔️ Challenge friends';
  }, 2500);
}

async function openChallengeIntro(id) {
  try {
    const doc = await fetchChallenge(id);
    currentChallenge = doc;
    const label = MODES[doc.mode]?.label ?? doc.mode;
    $('challenge-desc').textContent =
      `${doc.creator.name} scored ${doc.creator.score.toLocaleString()} ` +
      `in ${label} (${doc.rounds.length} rounds).`;
    show('challenge');
  } catch {
    history.replaceState({}, '', '/');
    show('home');
  }
}

function shareResult() {
  if (lastCert) {
    const cv = drawCertificate(lastCert);
    $('cert-img').src = cv.toDataURL('image/png');
    show('cert');
    track('certificate_view', { iq: lastCert.iq });
    return;
  }
  if (!shareText) return;
  copyText(
    shareText,
    () => {
      $('btn-share').textContent = '✅ Copied!';
      setTimeout(() => ($('btn-share').textContent = '📋 Share'), 1500);
    },
    () => {
      $('btn-share').textContent = '⚠️ Copy failed';
      setTimeout(() => ($('btn-share').textContent = '📋 Share'), 1500);
    },
  );
}

function certBlob() {
  return new Promise((resolve) =>
    drawCertificate(lastCert).toBlob(resolve, 'image/png'),
  );
}

// Deep links: /states, /iq, /daily … (or ?mode=states) start that mode directly.
const MODE_ALIASES = {
  classic: 'classic', daily: 'daily', streak: 'streak', time: 'time',
  states: 'states', usa: 'states', iq: 'iq', worldiq: 'iq',
};

function autoStartFromUrl() {
  const params = new URLSearchParams(location.search);
  const fromPath = location.pathname.replace(/\/+$/, '').slice(1).toLowerCase();
  const challengeId = params.get('challenge') || fromPath.match(/^c\/([a-z0-9]{4,10})$/)?.[1];
  if (challengeId) {
    openChallengeIntro(challengeId);
    return;
  }
  const mode = MODE_ALIASES[(params.get('mode') || fromPath).toLowerCase()];
  const diff = params.get('difficulty');
  if (['easy', 'normal', 'hard'].includes(diff)) {
    difficulty = diff;
    document.querySelectorAll('#difficulty-seg button').forEach((b) =>
      b.classList.toggle('active', b.dataset.diff === diff),
    );
  }
  if (mode) startGame(mode);
}

function quitToMenu() {
  if (location.pathname !== '/') history.replaceState({}, '', '/');
  currentChallenge = null;
  $('challenge-standings').classList.add('hidden');
  clearInterval(timerHandle);
  game = null;
  globe.clearMarkers();
  globe.pickEnabled = false;
  globe.autoRotate = true;
  globe.setBorders(false);
  globe.setStateBorders(false);
  $('globe-canvas').classList.remove('picking');
  renderHomeStats();
  show('home');
}

// ── wiring ────────────────────────────────────────────────────────
document.querySelectorAll('.mode-card').forEach((btn) => {
  btn.addEventListener('click', () => startGame(btn.dataset.mode));
});
$('btn-confirm').addEventListener('click', confirmGuess);
$('btn-next').addEventListener('click', nextRound);
$('btn-hint').addEventListener('click', () => {
  if (!game) return;
  const region = game.useContinent();
  const chip = $('hint-region');
  chip.textContent = `Somewhere in ${region}`;
  chip.classList.remove('hidden');
  $('btn-hint').disabled = true;
});
$('btn-borders').addEventListener('click', () => {
  if (!game) return;
  game.useBorders();
  if (game.mode === 'states') globe.setStateBorders(true);
  else globe.setBorders(true);
  $('btn-borders').disabled = true;
});
$('btn-quit').addEventListener('click', quitToMenu);
$('btn-home').addEventListener('click', quitToMenu);
$('btn-again').addEventListener('click', () => startGame(lastMode));
$('btn-share').addEventListener('click', shareResult);
$('btn-challenge').addEventListener('click', shareChallenge);
$('btn-challenge-accept').addEventListener('click', () => {
  if (!currentChallenge) return;
  track('challenge_accept', { mode: currentChallenge.mode });
  startGame(currentChallenge.mode, currentChallenge.rounds, {
    difficulty: currentChallenge.difficulty,
  });
});
$('btn-challenge-decline').addEventListener('click', () => {
  currentChallenge = null;
  history.replaceState({}, '', '/');
  show('home');
});

// ── scoreboard ────────────────────────────────────────────────────
const fmtScore = (mode, row) =>
  mode === 'streak' ? `🔥 ${row.score}`
  : mode === 'iq' ? `IQ ${row.meta?.iq ?? row.score}`
  : `${row.score.toLocaleString()}`;

async function loadBoard(mode) {
  const list = $('board-list');
  list.innerHTML = '<div class="board-empty">Loading…</div>';
  try {
    const { scores, total } = await fetchScores(mode, 10);
    if (!scores.length) {
      list.innerHTML = '<div class="board-empty">No scores yet — be the first!</div>';
      return;
    }
    const mine = getPlayerName();
    list.innerHTML = scores
      .map(
        (row, i) => `
        <div class="board-row${row.name === mine ? ' me' : ''}">
          <span class="br-rank">${i + 1}</span>
          <span class="br-name">${row.name.replace(/</g, '&lt;')}</span>
          <span class="br-score">${fmtScore(mode, row)}</span>
        </div>`,
      )
      .join('') + `<div class="board-empty" style="padding:10px 0 0">${total.toLocaleString()} ${mode === 'daily' ? 'players today' : 'entries'}</div>`;
  } catch {
    list.innerHTML = '<div class="board-empty">Leaderboard unavailable offline.</div>';
  }
}

$('btn-board').addEventListener('click', () => {
  show('board');
  loadBoard(document.querySelector('#board-tabs .active').dataset.board);
});
$('btn-board-close').addEventListener('click', () => show('home'));
document.querySelectorAll('#board-tabs button').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('#board-tabs button').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    loadBoard(btn.dataset.board);
  });
});

$('btn-submit-score').addEventListener('click', async () => {
  if (!lastSubmission) return;
  const name = $('player-name').value.trim();
  if (!name) {
    $('player-name').focus();
    return;
  }
  setPlayerName(name);
  const btn = $('btn-submit-score');
  btn.disabled = true;
  try {
    const { rank, total } = await submitScore({ name, ...lastSubmission });
    $('submit-row').classList.add('hidden');
    const res = $('submit-result');
    res.textContent = `Ranked #${rank} of ${total.toLocaleString()}${rank === 1 ? ' — 👑 top of the board!' : ''}`;
    res.classList.remove('hidden');
    track('score_submit', { mode: lastSubmission.mode, rank });
    lastSubmission = null;
  } catch (e) {
    btn.disabled = false;
    btn.textContent = '⚠️ Failed — retry?';
    setTimeout(() => (btn.textContent = '🏆 Submit score'), 1800);
  }
});
$('btn-cert-close').addEventListener('click', () => show('end'));
$('btn-cert-download').addEventListener('click', () => {
  const a = document.createElement('a');
  a.href = $('cert-img').src;
  a.download = `world-iq-${lastCert?.iq ?? 'certificate'}.png`;
  a.click();
  track('certificate_download', { iq: lastCert?.iq });
});
$('btn-cert-copy').addEventListener('click', async () => {
  const btn = $('btn-cert-copy');
  try {
    const blob = await certBlob();
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    btn.textContent = '✅ Copied!';
  } catch {
    btn.textContent = '⚠️ Try Download';
  }
  setTimeout(() => (btn.textContent = '📋 Copy image'), 1800);
});
$('btn-cert-link').addEventListener('click', () => {
  const btn = $('btn-cert-link');
  copyText(
    shareText ?? SITE_URL,
    () => (btn.textContent = '✅ Copied!'),
    () => (btn.textContent = '⚠️ Copy failed'),
  );
  setTimeout(() => (btn.textContent = '🔗 Copy link'), 1800);
});

window.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    if (!screens.result.classList.contains('hidden')) nextRound();
    else if (!screens.game.classList.contains('hidden') && !$('btn-confirm').disabled) {
      confirmGuess();
    }
  }
});

// ── boot ──────────────────────────────────────────────────────────
(async () => {
  globe = await createGlobe($('globe-canvas'));
  globe.onPick = onPick;
  window.__globe = globe; // debug/console handle
  renderHomeStats();
  $('loading').classList.add('fade');
  loadStatePolygons(); // async; states mode falls back to centroids until loaded
  autoStartFromUrl();
})();

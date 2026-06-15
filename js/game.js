import { LOCATIONS, US_STATES, regionForLocation } from './locations.js';
import { haversineKm } from './globe.js';
import { stateDistanceKm } from './geo.js';

export const MAX_POINTS = 5000;
export const STREAK_THRESHOLD_KM = 2000;
export const DIFFICULTY_SCORE_MULTIPLIERS = {
  easy: 0.9,
  normal: 1,
  hard: 1.15,
};

// decay = how many km it takes for the score to drop noticeably; states are
// small targets, so misses get punished on a much tighter scale.
export const MODES = {
  classic: { label: 'Classic', rounds: 10 },
  daily: { label: 'Daily Challenge', rounds: 5 },
  streak: { label: 'Streak', rounds: Infinity },
  time: { label: 'Time Attack', seconds: 120 },
  states: { label: 'USA States', rounds: 10, decay: 450 },
  iq: { label: 'World IQ', rounds: 12 },
};

const DIFFICULTY_SCORING_MODES = new Set(['classic', 'streak', 'time']);

// Deterministic PRNG so the Daily Challenge is identical for everyone.
function mulberry32(seed) {
  return function () {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashString(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function shuffled(arr, rand = Math.random) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function todayKey() {
  const d = new Date();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

export function poolFor(difficulty, categories) {
  const maxTier = { easy: 1, normal: 2, hard: 3 }[difficulty] ?? 2;
  return LOCATIONS.filter(
    (l) => l.tier <= maxTier && (!categories?.length || categories.includes(l.cat)),
  );
}

export function scoreFor(distanceKm, decay = 2000) {
  if (distanceKm < 25) return MAX_POINTS;
  return Math.round(MAX_POINTS * Math.exp(-distanceKm / decay));
}

const SNARK_MILD = [
  'Not bad… for a dart thrown blindfolded.',
  'The general vibe was there. The geography was not.',
  'An honest attempt. Wrong, but honest.',
  'Warm-ish. Like soup left out overnight.',
  'You were within one timezone… of the wrong place.',
  'So close, if you squint at a very small map.',
];

const SNARK_BRUTAL = [
  'Wrong hemisphere, but go off.',
  'Your geography teacher would like a word.',
  'Did you sneeze while clicking?',
  "That's not even the right ocean.",
  "Congratulations, you've invented a new continent.",
  'Magellan circled the globe for this?',
  'The pin landed. The dignity did not.',
  'GPS sold separately, apparently.',
  'Bold of you to pick a spot at random.',
];

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

// `distanceKm` is normalized to the classic 2000 km decay scale before the
// thresholds apply, so states-mode misses earn proportional disrespect.
export function ratingFor(distanceKm, decay = 2000) {
  const d = distanceKm * (2000 / decay);
  if (distanceKm < 25) return 'Bullseye! 🎯';
  if (d < 250) return 'Excellent!';
  if (d < 750) return 'Great shot!';
  if (d < 2000) return 'Good guess';
  if (d < 5000) return pick(SNARK_MILD);
  return pick(SNARK_BRUTAL);
}

export function emojiFor(distanceKm, decay = 2000) {
  const d = distanceKm * (2000 / decay);
  if (d < 250) return '🟩';
  if (d < 1000) return '🟨';
  if (d < 3000) return '🟧';
  return '🟥';
}

// ── World IQ ──────────────────────────────────────────────────────
// Thoroughly unscientific, extremely shareable.
const IQ_TITLES = [
  [145, 'Carmen Sandiego'],
  [130, 'Human GPS'],
  [115, 'Atlas Addict'],
  [100, 'Map Enjoyer'],
  [85, 'Casual Tourist'],
  [70, 'Geographically Optimistic'],
  [0, 'Flat Earth Curious'],
];

export function iqFor(score, rounds) {
  const avg = rounds ? score / (rounds * MAX_POINTS) : 0;
  const iq = Math.round(55 + avg * 90);
  const title = IQ_TITLES.find(([min]) => iq >= min)[1];
  return { iq, title };
}

export class Game {
  constructor({ mode, difficulty, categories, presetRounds = null }) {
    this.mode = mode;
    this.difficulty = mode === 'daily' ? 'normal' : difficulty;
    this.categories = mode === 'daily' ? [] : categories;
    this.score = 0;
    this.streak = 0;
    this.round = 0;
    this.results = [];
    this.lifelines = { continent: false, borders: false };
    this.over = false;
    this.decay = MODES[mode].decay ?? 2000;
    this.difficultyMultiplier = DIFFICULTY_SCORING_MODES.has(mode)
      ? DIFFICULTY_SCORE_MULTIPLIERS[this.difficulty] ?? 1
      : 1;

    if (mode === 'states') {
      this.queue = shuffled(US_STATES);
    } else if (mode === 'iq') {
      // The "exam" samples every tier evenly so the score reflects range,
      // not just whether the easy ones came up.
      const perTier = MODES.iq.rounds / 3;
      this.queue = shuffled(
        [1, 2, 3].flatMap((tier) =>
          shuffled(LOCATIONS.filter((l) => l.tier === tier)).slice(0, perTier),
        ),
      );
    } else if (mode === 'daily') {
      const pool = poolFor(this.difficulty, this.categories);
      const rand = mulberry32(hashString('maptap-' + todayKey()));
      this.queue = shuffled(pool, rand).slice(0, MODES.daily.rounds);
    } else {
      this.queue = shuffled(poolFor(this.difficulty, this.categories));
    }
    this.totalRounds =
      MODES[mode].rounds != null
        ? Math.min(MODES[mode].rounds, this.queue.length)
        : Infinity;

    // Challenge games replay an exact location list instead of a random draw.
    if (presetRounds?.length) {
      this.queue = presetRounds;
      this.totalRounds = presetRounds.length;
      this.isChallenge = true;
    }
  }

  get current() {
    return this.queue[this.round % this.queue.length];
  }

  // Lifelines cost a share of the round's points: continent −50%, borders −25%.
  useContinent() {
    this.lifelines.continent = true;
    return regionForLocation(this.current);
  }

  useBorders() {
    this.lifelines.borders = true;
  }

  get penaltyMultiplier() {
    return (this.lifelines.continent ? 0.5 : 1) * (this.lifelines.borders ? 0.75 : 1);
  }

  submitGuess(lat, lon) {
    const target = this.current;
    // States are areas, not points: anywhere inside counts as a perfect hit,
    // and misses measure distance to the border, not the centroid.
    const distanceKm =
      target.cat === 'state'
        ? stateDistanceKm(lat, lon, target.name, target.lat, target.lon)
        : haversineKm(lat, lon, target.lat, target.lon);
    const points = Math.round(
      scoreFor(distanceKm, this.decay) *
      this.difficultyMultiplier *
      this.penaltyMultiplier,
    );

    const result = {
      location: target,
      guess: { lat, lon },
      distanceKm,
      inside: target.cat === 'state' && distanceKm === 0,
      points,
      difficultyMultiplier: this.difficultyMultiplier,
      lifelinesUsed: { ...this.lifelines },
    };
    this.results.push(result);
    this.score += points;
    this.lifelines = { continent: false, borders: false };

    if (this.mode === 'streak') {
      if (distanceKm <= STREAK_THRESHOLD_KM) this.streak += 1;
      else this.over = true;
    }
    return result;
  }

  nextRound() {
    this.round += 1;
    if (this.round >= this.totalRounds) this.over = true;
    return !this.over;
  }
}

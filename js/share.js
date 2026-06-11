// Renders the World IQ certificate as a canvas image (1200×675, X-card ratio).

export const SITE_URL = 'https://openglobe.tomlikesrobots.com';

const SQUARE_COLORS = {
  '🟩': '#4ade80',
  '🟨': '#facc15',
  '🟧': '#fb923c',
  '🟥': '#f87171',
};

export function drawCertificate({ iq, title, emojis, score }) {
  const W = 1200;
  const H = 675;
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const ctx = cv.getContext('2d');

  // Deep-space backdrop
  const grad = ctx.createRadialGradient(W / 2, H / 2, 100, W / 2, H / 2, 800);
  grad.addColorStop(0, '#0e2240');
  grad.addColorStop(1, '#05080f');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);
  for (let i = 0; i < 150; i++) {
    ctx.fillStyle = `rgba(190, 210, 240, ${0.15 + Math.random() * 0.55})`;
    ctx.beginPath();
    ctx.arc(Math.random() * W, Math.random() * H, 0.4 + Math.random() * 1.5, 0, 7);
    ctx.fill();
  }

  // Gilded double frame
  ctx.strokeStyle = '#c9a14f';
  ctx.lineWidth = 6;
  ctx.strokeRect(28, 28, W - 56, H - 56);
  ctx.lineWidth = 1.5;
  ctx.strokeRect(42, 42, W - 84, H - 84);

  ctx.textAlign = 'center';

  ctx.fillStyle = '#9fb4d8';
  ctx.font = '600 26px Georgia, serif';
  ctx.fillText('🌍  O P E N G L O B E  🌍', W / 2, 102);

  ctx.fillStyle = '#e8f0ff';
  ctx.font = 'italic 34px Georgia, serif';
  ctx.fillText('Certificate of Geographic Intelligence', W / 2, 158);

  ctx.fillStyle = '#ffc14d';
  ctx.font = '800 150px Georgia, serif';
  ctx.fillText(String(iq), W / 2, 320);
  ctx.fillStyle = '#9fb4d8';
  ctx.font = '600 24px Georgia, serif';
  ctx.fillText('W O R L D   I Q', W / 2, 362);

  ctx.fillStyle = '#e8f0ff';
  ctx.font = 'italic 42px Georgia, serif';
  ctx.fillText(`“${title}”`, W / 2, 435);

  // Round-by-round squares
  const squares = [...emojis];
  const size = 34;
  const gap = 10;
  let x = W / 2 - (squares.length * size + (squares.length - 1) * gap) / 2;
  for (const sq of squares) {
    ctx.fillStyle = SQUARE_COLORS[sq] ?? '#7a8aa5';
    ctx.beginPath();
    ctx.roundRect(x, 468, size, size, 7);
    ctx.fill();
    x += size + gap;
  }

  const date = new Date().toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
  ctx.fillStyle = '#9fb4d8';
  ctx.font = '24px Georgia, serif';
  ctx.fillText(`${score.toLocaleString()} points  ·  ${date}`, W / 2, 562);

  ctx.fillStyle = '#4da3ff';
  ctx.font = '600 27px Georgia, serif';
  ctx.fillText(SITE_URL.replace('https://', ''), W / 2, 612);

  return cv;
}

// Clipboard helper that actually reports failure instead of dying silently
// (the hosted bug: writeText can reject — NotAllowedError — with no feedback).
export function copyText(text, onDone, onFail) {
  const legacy = () => {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    ta.remove();
    (ok ? onDone : onFail)?.();
  };
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text).then(onDone, legacy);
  } else {
    legacy();
  }
}

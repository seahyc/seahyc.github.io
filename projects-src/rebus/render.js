// Draws each puzzle as a self-contained Scalable Vector Graphics (SVG) string.
// The same markup is shown in the browser and can be rasterised for the
// Telegram bot. Ink uses CSS variables so it follows the light/dark theme;
// emoji keep their own colours. No answer text is ever drawn.

const CJK = '"Noto Sans CJK SC","Noto Sans SC","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif';
const EMOJI = '"Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji","Twemoji Mozilla",sans-serif';

function text(x, y, size, content, o = {}) {
  const { font = EMOJI, weight = 400, fill = "var(--ink)", anchor = "middle", rotate = 0, opacity = 1, spacing = 0 } = o;
  const rot = rotate ? ` transform="rotate(${rotate} ${x} ${y})"` : "";
  const ls = spacing ? ` letter-spacing="${spacing}"` : "";
  return `<text x="${x}" y="${y}" font-size="${size}" font-family='${font}' font-weight="${weight}" fill="${fill}" text-anchor="${anchor}" dominant-baseline="central"${rot}${ls} opacity="${opacity}">${content}</text>`;
}

function svg(body) {
  return `<svg viewBox="0 0 600 600" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Rebus puzzle picture">${body}</svg>`;
}

// ---- English (emoji) ----

function rain() {
  let s = "";
  // Cloud
  s += `<g fill="var(--soft)"><ellipse cx="300" cy="120" rx="150" ry="62"/><ellipse cx="205" cy="135" rx="80" ry="48"/><ellipse cx="395" cy="135" rx="85" ry="50"/><ellipse cx="300" cy="95" rx="95" ry="50"/></g>`;
  // Rain strokes
  s += `<g stroke="var(--soft)" stroke-width="7" stroke-linecap="round" opacity="0.8">`;
  for (const [x, y] of [[150, 250], [450, 240], [120, 400], [480, 420], [300, 540], [200, 520], [400, 540]]) {
    s += `<line x1="${x}" y1="${y}" x2="${x - 14}" y2="${y + 34}"/>`;
  }
  s += `</g>`;
  // Falling cats and dogs
  s += text(185, 300, 92, "🐱", { rotate: -18 });
  s += text(415, 320, 92, "🐶", { rotate: 16 });
  s += text(300, 425, 96, "🐱", { rotate: 8 });
  s += text(150, 490, 84, "🐶", { rotate: -12 });
  s += text(455, 500, 84, "🐱", { rotate: 14 });
  return svg(s);
}

function needle() {
  let s = "";
  const xs = [95, 200, 305, 410, 515];
  const ys = [95, 200, 305, 410, 515];
  let i = 0;
  for (const y of ys) for (const x of xs) {
    if (x === 305 && y === 305) continue; // the needle hides here
    const rot = ((i * 37) % 21) - 10;
    s += text(x, y, 84, "🌾", { rotate: rot, opacity: 0.95 });
    i++;
  }
  s += text(305, 305, 66, "🪡", { rotate: -30 });
  return svg(s);
}

function ice() {
  let s = "";
  // Ice cube
  s += text(320, 380, 210, "🧊");
  // Crack lines on the ice
  s += `<g stroke="var(--ink)" stroke-width="6" fill="none" stroke-linecap="round" opacity="0.75">
    <path d="M300 320 L330 370 L305 415"/>
    <path d="M330 370 L380 385"/>
    <path d="M305 415 L340 455"/>
  </g>`;
  // Hammer swinging in
  s += text(185, 165, 150, "🔨", { rotate: -35 });
  // Motion arc + shards
  s += `<path d="M120 230 Q 200 150 300 200" stroke="var(--accent)" stroke-width="7" fill="none" stroke-linecap="round" opacity="0.7"/>`;
  s += text(470, 250, 46, "🧊", { rotate: 20, opacity: 0.9 });
  s += text(500, 330, 34, "🧊", { rotate: -15, opacity: 0.8 });
  return svg(s);
}

function milk() {
  let s = "";
  // Crying face above
  s += text(300, 150, 150, "😢");
  // Spilled glass, tipped over
  s += text(330, 380, 165, "🥛", { rotate: 115 });
  // Puddle
  s += `<ellipse cx="300" cy="510" rx="160" ry="34" fill="var(--milk)" stroke="var(--soft)" stroke-width="4"/>`;
  s += `<ellipse cx="430" cy="490" rx="40" ry="14" fill="var(--milk)" stroke="var(--soft)" stroke-width="3"/>`;
  // A couple of tears
  s += `<g fill="var(--soft)"><path d="M245 235 q -12 26 0 34 q 12 -8 0 -34"/><path d="M355 235 q -12 26 0 34 q 12 -8 0 -34"/></g>`;
  return svg(s);
}

function arm() {
  let s = "";
  s += text(115, 300, 130, "💰");
  s += text(235, 300, 78, "=", { font: CJK, weight: 700, fill: "var(--ink)" });
  s += text(345, 300, 120, "💪");
  s += text(450, 300, 64, "+", { font: CJK, weight: 700, fill: "var(--ink)" });
  s += text(540, 300, 120, "🦵");
  return svg(s);
}

// ---- Chinese (character typography) ----

function door() {
  const door = (x) => text(x, 300, 340, "门", { font: CJK, weight: 700 });
  let s = `<defs>
    <clipPath id="doorL"><rect x="0" y="0" width="300" height="600"/></clipPath>
    <clipPath id="doorR"><rect x="300" y="0" width="300" height="600"/></clipPath>
  </defs>`;
  s += `<g clip-path="url(#doorL)">${door(240)}</g>`;
  s += `<g clip-path="url(#doorR)">${door(360)}</g>`;
  s += text(300, 330, 200, "山", { font: CJK, weight: 700, fill: "var(--accent)" });
  return svg(s);
}

function ox() {
  let s = "";
  const pos = [150, 300, 450];
  for (const y of pos) for (const x of pos) s += text(x, y, 128, "牛", { font: CJK, weight: 700 });
  s += text(520, 540, 72, "毛", { font: CJK, weight: 700, fill: "var(--accent)" });
  return svg(s);
}

function qin() {
  let s = "";
  s += text(150, 330, 185, "琴", { font: CJK, weight: 700 });
  s += text(455, 330, 185, "牛", { font: CJK, weight: 700 });
  // Music drifting from the qin toward the cow
  s += text(295, 215, 62, "♪", { font: CJK, fill: "var(--accent)" });
  s += text(340, 320, 72, "♫", { font: CJK, fill: "var(--accent)" });
  s += text(295, 430, 58, "♪", { font: CJK, fill: "var(--accent)" });
  return svg(s);
}

function half() {
  let s = `<defs>
    <clipPath id="halfXin"><rect x="0" y="0" width="185" height="600"/></clipPath>
    <clipPath id="halfYi"><rect x="300" y="0" width="125" height="600"/></clipPath>
  </defs>`;
  s += `<g clip-path="url(#halfXin)">${text(185, 300, 230, "信", { font: CJK, weight: 700 })}</g>`;
  s += `<g clip-path="url(#halfYi)">${text(425, 300, 230, "疑", { font: CJK, weight: 700 })}</g>`;
  // Dashed cut lines to read as "half"
  s += `<g stroke="var(--soft)" stroke-width="4" stroke-dasharray="10 10" opacity="0.9">
    <line x1="185" y1="150" x2="185" y2="450"/>
    <line x1="425" y1="150" x2="425" y2="450"/>
  </g>`;
  return svg(s);
}

function hair() {
  let s = "";
  // A single hair strand from the top, holding a heavy weight
  s += `<path d="M300 40 C 296 130 304 210 300 290" stroke="var(--ink)" stroke-width="3.5" fill="none" stroke-linecap="round"/>`;
  s += `<circle cx="300" cy="40" r="7" fill="var(--ink)"/>`;
  // Heavy weight
  s += `<g>
    <path d="M200 320 L400 320 L430 470 Q430 500 400 500 L200 500 Q170 500 170 470 Z" fill="var(--soft)"/>
    <rect x="255" y="295" width="90" height="34" rx="10" fill="var(--soft)"/>
  </g>`;
  s += text(300, 415, 96, "千钧", { font: CJK, weight: 700, fill: "var(--ink)" });
  return svg(s);
}

const RENDERERS = { rain, needle, ice, milk, arm, door, ox, qin, half, hair };

export function renderPuzzle(key) {
  const fn = RENDERERS[key];
  if (!fn) throw new Error(`unknown puzzle render: ${key}`);
  return fn();
}
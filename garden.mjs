#!/usr/bin/env node
// Draws every commit I made as a garden: one flower per month, one dot per commit.
//
//   git config --local --add garden.author me@example.com   (once per address)
//   node garden.mjs
//
// Only the number of commits per month and language ends up in the pictures.
// No names of repositories, no messages, no days, no times.

import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const HERE = import.meta.dirname;
const CACHE = join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "commit-garden");
const BIG = { maxBuffer: 1 << 28 };

const LANGUAGES = {
  Rust: ["rs"],
  "C / C++": ["c", "h", "cpp", "hpp", "cc", "ino"],
  Dart: ["dart"],
  Python: ["py"],
  Web: ["js", "mjs", "ts", "tsx", "jsx", "html", "css", "svelte", "astro"],
};
const OTHER = "Other";
const NAMES = [...Object.keys(LANGUAGES), OTHER];
const BY_ENDING = new Map(
  Object.entries(LANGUAGES).flatMap(([name, endings]) => endings.map((ending) => [ending, name])),
);

// ---------------------------------------------------------------- the commits

async function repositories() {
  const { stdout } = await run("gh", [
    "api", "--paginate", "user/repos?per_page=100", "--jq", ".[].full_name",
  ], BIG);
  return stdout.trim().split("\n").filter(Boolean);
}

/** A copy without the contents of files, which is small and quick to update. */
async function copy(name) {
  const folder = join(CACHE, name.replace("/", "_"));
  if (existsSync(folder)) {
    await run("git", ["-C", folder, "fetch", "-q", "--prune", "origin", "+refs/heads/*:refs/heads/*"]);
  } else {
    await run("git", ["clone", "-q", "--bare", "--filter=blob:none", `git@github.com:${name}.git`, folder]);
  }
  return folder;
}

async function commits(folder, authors) {
  const { stdout } = await run("git", [
    "-C", folder, "log", "--branches", "--no-merges", "--no-renames", "--name-only",
    "--date=format:%Y-%m", "--format=%x00%H%x09%ae%x09%ad",
  ], BIG);
  return stdout.split("\0").slice(1).flatMap((entry) => {
    const [head, ...files] = entry.split("\n");
    const [id, author, month] = head.split("\t");
    return authors.has(author.toLowerCase()) ? [{ id, month, language: language(files) }] : [];
  });
}

/** The language that most of the changed files have. */
function language(files) {
  const count = {};
  for (const file of files) {
    const name = BY_ENDING.get(file.split(".").pop().toLowerCase());
    if (name) count[name] = (count[name] ?? 0) + 1;
  }
  return Object.entries(count).sort((a, b) => b[1] - a[1])[0]?.[0] ?? OTHER;
}

/** Works on a few at a time. */
async function each(list, limit, work) {
  const left = [...list];
  await Promise.all(Array.from({ length: limit }, async () => {
    while (left.length) await work(left.shift());
  }));
}

async function months() {
  const config = execFileSync("git", ["-C", HERE, "config", "--get-all", "garden.author"], { encoding: "utf8" });
  const authors = new Set(config.trim().toLowerCase().split("\n"));
  mkdirSync(CACHE, { recursive: true });
  const all = new Map();
  await each(await repositories(), 8, async (name) => {
    for (const commit of await commits(await copy(name), authors)) all.set(commit.id, commit);
  });
  const found = new Map();
  for (const { month, language } of all.values()) {
    if (!found.has(month)) found.set(month, Object.fromEntries(NAMES.map((name) => [name, 0])));
    found.get(month)[language] += 1;
  }
  const [first, last] = [[...found.keys()].sort()[0], [...found.keys()].sort().at(-1)];
  const list = [];
  for (let [year, month] = first.split("-").map(Number); ; month === 12 ? (year++, (month = 1)) : month++) {
    const key = `${year}-${String(month).padStart(2, "0")}`;
    const languages = found.get(key) ?? {};
    list.push({ key, year, month, languages, count: Object.values(languages).reduce((a, b) => a + b, 0) });
    if (key === last) return list;
  }
}

// ---------------------------------------------------------------- the picture

const THEMES = {
  light: {
    ink: "#1f2328", soft: "#59636e", ground: "#d1d9e0", stem: "#7fb58f",
    dots: ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#a3a3a3"],
  },
  dark: {
    ink: "#f0f6fc", soft: "#9198a1", ground: "#3d444d", stem: "#2f6b46",
    dots: ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#75757a"],
  },
};
const WIDTH = 840;
const HEIGHT = 380;
const GROUND = 342;
const SIDE = 22;
/** Room for the words at the top left. */
const WORDS = { right: 400, bottom: 104 };
/** Widths of letters that are not 7 pixels wide. */
const LETTERS = { " ": 3.6, "/": 3.8, r: 4.6, t: 4, C: 9, D: 9.6, R: 8.6, P: 8, W: 12, O: 10, s: 6 };
const GOLDEN = Math.PI * (3 - Math.sqrt(5));

/** The same number between 0 and 1 for the same month every time. */
const chance = (seed) => {
  const x = Math.sin(seed * 127.1 + 11.7) * 43758.5453;
  return x - Math.floor(x);
};
const round = (value) => Number(value.toFixed(1));

/** Points on the stem from the ground to the flower. */
function stem({ root, x, y }) {
  const middle = (GROUND + y) / 2;
  return Array.from({ length: 13 }, (_, step) => {
    const t = step / 12;
    const [a, b, c, d] = [(1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t ** 3];
    return { x: (a + b) * root + (c + d) * x, y: a * GROUND + b * middle + c * (middle + 14) + d * y };
  });
}
const covers = (flower, points) =>
  points.some((point) => Math.hypot(flower.x - point.x, flower.y - point.y) < flower.radius + 5);

const crosses = (one, two) =>
  one.some((a) => two.some((b) => Math.hypot(a.x - b.x, a.y - b.y) < 8));

/** Finds a place for every flower, the large ones first. */
function arrange(list) {
  for (let space = 4.9; ; space *= 0.96) {
    const plants = list
      .map((month, at) => ({
        ...month,
        at,
        root: SIDE + 8 + (at * (WIDTH - 2 * SIDE - 16)) / Math.max(1, list.length - 1),
        radius: space * Math.sqrt(month.count) + 1,
      }))
      .filter((plant) => plant.count > 0);
    const placed = [];
    const fits = [...plants].sort((a, b) => b.radius - a.radius).every((plant) => {
      const { root, radius, at } = plant;
      const wish = GROUND - 30 - radius * 1.9 - 35 * chance(at);
      let best;
      for (let y = radius + 6; y <= GROUND - radius - 16; y += 4) {
        for (let x = Math.max(radius + 4, root - 200); x <= Math.min(WIDTH - radius - 4, root + 200); x += 4) {
          if (x - radius < WORDS.right && y - radius < WORDS.bottom) continue;
          if (placed.some((other) => Math.hypot(other.x - x, other.y - y) < other.radius + radius + 7)) continue;
          const aside = Math.abs(x - root);
          // Stems grow up, not along the ground.
          const flat = Math.max(0, aside - (GROUND - y) * 0.85);
          let cost = aside * 1.2 + Math.abs(y - wish) + flat * 8;
          if (best && cost >= best.cost) continue;
          // No stem runs across another flower.
          const here = { root, x, y, radius };
          const points = stem(here);
          if (placed.some((other) => covers(other, points) || covers(here, other.stem))) continue;
          cost += 25 * placed.filter((other) => crosses(points, other.stem)).length;
          if (!best || cost < best.cost) best = { x, y, cost, stem: points };
        }
      }
      if (best) placed.push(Object.assign(plant, best));
      return best;
    });
    if (fits) return { plants, space };
  }
}

function draw(list, theme) {
  const colors = THEMES[theme];
  const { plants, space } = arrange(list);
  const total = list.reduce((sum, month) => sum + month.count, 0);
  const since = new Date(Date.UTC(list[0].year, list[0].month - 1)).toLocaleString("en", {
    month: "long", year: "numeric", timeZone: "UTC",
  });
  const number = total.toLocaleString("en");
  const title = `${number} commits since ${since}, one flower per month and one dot per commit`;
  const out = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WIDTH} ${HEIGHT}" width="${WIDTH}" height="${HEIGHT}" role="img" aria-label="${title}">`,
    `<title>${title}</title>`,
    `<style>
text{font-family:system-ui,-apple-system,'Segoe UI','DejaVu Sans',sans-serif;fill:${colors.soft};font-size:14px}
.n{font-size:30px;font-weight:650;letter-spacing:-.6px;fill:${colors.ink}}
.y{font-size:13px}
.s{fill:none;stroke:${colors.stem};stroke-linecap:round;stroke-dasharray:1;animation:s .9s cubic-bezier(.3,0,.2,1) backwards}
.l{fill:${colors.stem};transform-box:fill-box;animation:d .5s ease-out backwards}
.p{animation:p 7s ease-in-out infinite alternate}
.d circle{transform-box:fill-box;transform-origin:center;animation:d .45s cubic-bezier(.3,1.6,.5,1) backwards}
${NAMES.map((_, at) => `.c${at}{fill:${colors.dots[at]}}`).join("")}
@keyframes s{from{stroke-dashoffset:1}to{stroke-dashoffset:0}}
@keyframes d{from{transform:scale(0)}to{transform:scale(1)}}
@keyframes p{from{transform:rotate(-.7deg)}to{transform:rotate(.7deg)}}
@media(prefers-reduced-motion:reduce){.s,.l,.p,.d circle{animation:none}}
</style>`,
    `<path d="M${SIDE - 14} ${GROUND + 0.5}H${WIDTH - SIDE + 14}" stroke="${colors.ground}"/>`,
  ];

  for (const [at, month] of list.entries()) {
    if (at > 0 && month.month !== 1) continue;
    const x = SIDE + 8 + (at * (WIDTH - 2 * SIDE - 16)) / Math.max(1, list.length - 1);
    // The first year rarely starts in January.
    const label = at === 0 && month.month !== 1 ? since.replace(/^(\w{3})\w*/, "$1") : month.year;
    if (at === 0 && month.month > 10) continue;
    out.push(`<path d="M${round(x)} ${GROUND}v6" stroke="${colors.ground}"/>`);
    out.push(`<text class="y" x="${round(at === 0 ? SIDE - 14 : x)}" y="${GROUND + 23}" text-anchor="${at === 0 ? "start" : "middle"}">${label}</text>`);
  }

  // Everything grows in the order in which it happened. Small flowers are in front.
  const start = (plant) => 0.3 + (3.4 * plant.at) / Math.max(1, list.length - 1);
  for (const plant of [...plants].sort((a, b) => b.radius - a.radius)) {
    const { root, x, y, radius, at, count } = plant;
    const begin = start(plant);
    const thick = round(1.4 + Math.min(3, radius / 24));
    const middle = (GROUND + y) / 2;
    const sway = `transform-origin:${round(root)}px ${GROUND}px;animation-delay:${round(-7 * chance(at + 50))}s`;
    out.push(`<g class="p" style="${sway}">`);
    out.push(
      `<path class="s" pathLength="1" stroke-width="${thick}" style="animation-delay:${round(begin)}s" ` +
        `d="M${round(root)} ${GROUND}C${round(root)} ${round(middle)} ${round(x)} ${round(middle + 14)} ${x} ${y}"/>`,
    );
    const low = GROUND - (GROUND - y) * 0.2;
    const size = Math.min(15, 6 + radius / 6);
    const side = chance(at + 9) < 0.5 ? -1 : 1;
    out.push(
      `<path class="l" style="transform-origin:${side < 0 ? "100%" : "0"} 100%;animation-delay:${round(begin + 0.35)}s" ` +
        `d="M${round(root)} ${round(low)}q${round(side * size * 0.2)} ${round(-size * 0.8)} ${round(side * size)} ${round(-size * 0.8)}q${round(-side * size * 0.1)} ${round(size * 0.8)} ${round(-side * size)} ${round(size * 0.8)}z"/>`,
    );
    // Seeds of a sunflower: every dot has the same room. One ring per language,
    // the most frequent one outside.
    const order = NAMES.map((name, index) => [index, plant.languages[name]]).sort((a, b) => a[1] - b[1]);
    const dots = order.flatMap(([index, many]) => Array(many).fill(index));
    const turn = chance(at + 3) * 6.28;
    const speed = Math.min(1.6, 0.25 + count * 0.012);
    out.push(`<g class="d">`);
    dots.forEach((color, index) => {
      const far = count === 1 ? 0 : space * Math.sqrt(index + 0.5);
      const angle = turn + index * GOLDEN;
      out.push(
        `<circle class="c${color}" cx="${round(x + far * Math.cos(angle))}" cy="${round(y + far * Math.sin(angle))}" ` +
          `r="${round(space * 0.7)}" style="animation-delay:${(begin + 0.6 + (speed * index) / count).toFixed(2)}s"/>`,
      );
    });
    out.push("</g></g>");
  }

  out.push(`<text class="n" x="8" y="34">${number} commits</text>`);
  out.push(`<text x="8" y="58">One dot per commit, one flower per month, mostly from private repositories.</text>`);
  let x = 8;
  for (const [at, name] of NAMES.entries()) {
    if (!list.some((month) => month.languages[name])) continue;
    out.push(`<circle class="c${at}" cx="${x + 5}" cy="82" r="5"/><text class="y" x="${x + 15}" y="86.5">${name}</text>`);
    x += 34 + [...name].reduce((sum, letter) => sum + (LETTERS[letter] ?? 7), 0);
  }
  out.push("</svg>\n");
  return out.join("\n");
}

const list = await months();
for (const theme of Object.keys(THEMES)) writeFileSync(join(HERE, `garden-${theme}.svg`), draw(list, theme));
console.log(`${list.reduce((sum, month) => sum + month.count, 0)} commits in ${list.filter((month) => month.count).length} months`);

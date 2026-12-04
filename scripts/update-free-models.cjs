/*
 * Rewrites the OpenRouter free section of js/config.js from a live model id list.
 *
 * Usage: node scripts/update-free-models.cjs [ids-file]
 *   ids-file defaults to live-free-models.txt (one OpenRouter id per line).
 *
 * Existing entries are preserved verbatim (name, badge, intel, ctx, vision, params
 * and description survive the update); only retired ids are dropped and newly
 * available ones appended with sensible defaults.
 */
const fs = require('fs');
const path = require('path');

const SECTION = 'OpenRouter free';
const root = path.resolve(__dirname, '..');
const idsFile = path.resolve(root, process.argv[2] || 'live-free-models.txt');
const configFile = path.join(root, 'js', 'config.js');

function fail(msg) {
  console.error('update-free-models:', msg);
  process.exit(1);
}

if (!fs.existsSync(idsFile)) fail(`missing ${idsFile}`);
if (!fs.existsSync(configFile)) fail(`missing ${configFile}`);

const live = [
  ...new Set(
    fs
      .readFileSync(idsFile, 'utf8')
      .split('\n')
      .map((x) => x.trim())
      .filter((x) => x && !x.startsWith('~') && x.includes('/') && x.endsWith(':free')),
  ),
].sort();

// Refuse to run on an empty/partial catalog: that would delete every free model.
if (live.length < 5) fail(`refusing to rewrite from ${live.length} id(s) — catalog fetch looks broken`);

const liveSet = new Set(live);
const source = fs.readFileSync(configFile, 'utf8');
const lines = source.split('\n');

// Any apiId already in the catalog counts as present, even when it lives in
// another group (e.g. a free NVIDIA model featured in "featured"). Re-adding
// those would create duplicate entries for the same id.
const allIds = new Set([...source.matchAll(/apiId: '([^']+)'/g)].map((m) => m[1]));

const start = lines.findIndex((l) => l.includes(`── ${SECTION} ──`));
if (start === -1) fail(`could not find the "${SECTION}" section marker`);

let end = lines.findIndex((l, i) => i > start && /^ {2}\/\* ── /.test(l));
if (end === -1) fail('could not find the section that follows the free models');

// Parse existing entries into blocks of raw lines, keyed by apiId.
const blocks = [];
const notes = [];
let current = null;
for (let i = start + 1; i < end; i++) {
  const line = lines[i];
  if (!current && /^ {2}\/\/ /.test(line) && !line.includes('Audited ')) {
    notes.push(line);
  } else if (/^ {2}'[^']+': \{$/.test(line)) {
    current = { lines: [line], apiId: null };
    blocks.push(current);
  } else if (current) {
    current.lines.push(line);
    const m = line.match(/apiId: '([^']+)'/);
    if (m) current.apiId = m[1];
    if (/^ {2}\},$/.test(line)) current = null;
  }
}

// One entry per apiId: duplicate blocks for the same id are a silent-overwrite
// bug in the object literal, so keep the richest copy and drop the rest.
const byId = new Map();
for (const b of blocks) {
  if (!b.apiId || !liveSet.has(b.apiId)) continue;
  const prev = byId.get(b.apiId);
  if (!prev || b.lines.length > prev.lines.length) byId.set(b.apiId, b);
}
const kept = blocks.filter((b) => b.apiId && byId.get(b.apiId) === b);
const keptIds = new Set(kept.map((b) => b.apiId));
const usedKeys = new Set(
  blocks.map((b) => (b.lines[0].match(/^ {2}'([^']+)'/) || [])[1]).filter(Boolean),
);

const titleCase = (s) =>
  s
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => (/^\d/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ');

function makeKey(id) {
  const base =
    id
      .split('/')
      .pop()
      .replace(':free', '')
      .replace(/[^a-z0-9]+/gi, '-')
      .replace(/^-+|-+$/g, '')
      .toLowerCase()
      .slice(0, 20) || 'or-free';
  let key = base;
  let n = 2;
  while (usedKeys.has(key)) key = `${base}-${n++}`;
  usedKeys.add(key);
  return key;
}

function makeBlock(id) {
  const slug = id.split('/').pop().replace(':free', '');
  const name = titleCase(slug);
  const key = makeKey(id);
  return [
    `  '${key}': {`,
    `    name: '${name}',`,
    `    badge: '${(name.length > 12 ? name.slice(0, 12) : name).toUpperCase()}',`,
    `    group: 'or_free',`,
    `    provider: 'openrouter',`,
    `    apiId: '${id}',`,
    `    isFree: true,`,
    `    intel: 3,`,
    `    ctx: '—',`,
    `    desc: 'Free via OpenRouter.',`,
    `  },`,
  ];
}

const added = live
  .filter((id) => !keptIds.has(id) && !allIds.has(id))
  .map(makeBlock);
const today = new Date().toISOString().slice(0, 10);

const section = [
  lines[start],
  `  // Audited ${today} against live OpenRouter catalog (${kept.length} kept, ${added.length} added, ${blocks.length - kept.length} removed)`,
  ...kept.flatMap((b) => b.lines),
  ...added.flat(),
  ...notes,
];

const out = [...lines.slice(0, start), ...section, ...lines.slice(end)];
fs.writeFileSync(configFile, out.join('\n'));

console.log(
  `js/config.js: ${kept.length} kept, ${added.length} added, ${blocks.length - kept.length} removed`,
);
if (blocks.length - kept.length) {
  const removed = blocks
    .filter((b) => !(b.apiId && liveSet.has(b.apiId)))
    .map((b) => b.apiId || '(no apiId)');
  console.log('removed:', removed.join(', '));
}

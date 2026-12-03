// Token launch radar (token-radar-01 entry). Node 22+, standard library only, no network.
//
// Reads the sealed DefiLlama snapshot (--input <snapshot.json|dir>, default /input/snapshot.json),
// scores every pre-token protocol with the model in lib/model.ts, and writes into the output
// directory (--output <dir>, else MAKEFUN_OUTPUT_DIR, else /output):
//
//   board.json            the ranked board: up to 200 rows, ranks 1..N, a farm plan on every row
//   dashboard/            this repository's dashboard, plus rows.js, the data it renders from
//   screenshots/          this repository's three screenshots of the rendered dashboard
//   dossier.json          the judge's dossier, written by buildDossier from vendor/makefun-board.ts
//
// The run is deterministic: the same snapshot in, byte-identical files out.
//
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardProblem, buildBoard, dashboardScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const here = fileURLToPath(new URL('.', import.meta.url));

/** The gate's own caps, passed to buildDossier so an over-cap output is refused here, not there. */
const TEXT_MAX_BYTES = 65_536;
const SCREENSHOT_CAPS = { max: 4, max_bytes: 524_288 };
const DASHBOARD_CAPS = { max_files: 400, max_bytes: 4_194_304 };
const PLAIN_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

/** The value of `--name <value>` or `--name=<value>` in the arguments, else the fallback. */
function argValue(name: string, fallback: string): string {
  const args = process.argv.slice(2);
  const at = args.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < args.length) return args[at + 1]!;
  const glued = args.find((a) => a.startsWith(`--${name}=`));
  return glued === undefined ? fallback : glued.slice(name.length + 3);
}

function fail(message: string): never {
  process.stderr.write(`token radar: ${message}\n`);
  process.exit(1);
}

const inputArg = argValue('input', '/input/snapshot.json');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) fail(`no snapshot at ${inputFile}: pass --input <snapshot.json|directory>`);
const outDir = argValue('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
const { board, stats } = buildBoard(snapshot);
const problem = boardProblem(board, snapshot);
if (problem !== null) fail(`the model wrote a board the gate refuses: ${problem}`);

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'board.json'), `${JSON.stringify({ rows: board })}\n`);

/** Copy a directory tree of regular files, skipping dot-names, in name order. Returns the count. */
function copyTree(from: string, to: string): number {
  if (!existsSync(from)) return 0;
  mkdirSync(to, { recursive: true });
  let count = 0;
  for (const name of readdirSync(from).sort()) {
    if (name.startsWith('.')) continue;
    const src = join(from, name);
    const st = statSync(src);
    if (st.isDirectory()) count += copyTree(src, join(to, name));
    else if (st.isFile()) {
      copyFileSync(src, join(to, name));
      count++;
    }
  }
  return count;
}

const dashFiles = copyTree(join(here, 'dashboard'), join(outDir, 'dashboard'));
if (dashFiles < 3) fail(`dashboard/ holds ${dashFiles} files: the page needs index.html, a stylesheet and a script`);
// The dashboard's data sits beside the page it feeds, and sorts last in the dossier's text.
const script = dashboardScript(board, snapshot, stats);
// The page states its counts from this same object; refuse a run whose stated board size is
// not the board's, so a number the dashboard displays can never drift from the data behind it.
const statedBoard = /"board":(\d+)/.exec(script);
if (statedBoard === null || Number(statedBoard[1]) !== board.length) {
  fail(`the dashboard states ${statedBoard?.[1] ?? 'no'} board rows; the board holds ${board.length}`);
}
writeFileSync(join(outDir, 'dashboard', 'rows.js'), script);

const shotNames = existsSync(join(here, 'screenshots'))
  ? readdirSync(join(here, 'screenshots')).filter((n) => !n.startsWith('.')).sort()
  : [];
for (const name of shotNames) {
  if (!PLAIN_NAME.test(name)) fail(`screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters`);
}
const shotFiles = copyTree(join(here, 'screenshots'), join(outDir, 'screenshots'));
if (shotFiles < 3) fail(`screenshots/ holds ${shotFiles} images: hand in 3, the board, a detail view and a filtered view`);

// The dossier is written last: the gate rebuilds it from this output and compares bytes.
writeFileSync(
  join(outDir, 'dossier.json'),
  buildDossier(outDir, { text_max_bytes: TEXT_MAX_BYTES, screenshots: SCREENSHOT_CAPS, dashboard: DASHBOARD_CAPS }),
);

process.stdout.write(
  `token radar: ${stats.protocols} protocols (${stats.pre_token} pre-token, ${stats.set_aside} set aside, ${stats.live_token} already trading), ` +
    `${stats.watchlist} on the watchlist, ${board.length} rows ranked\n` +
    `token radar: wrote board.json, dashboard/ (${dashFiles + 1} files incl. rows.js), screenshots/ (${shotFiles} images) and dossier.json under ${outDir}\n`,
);

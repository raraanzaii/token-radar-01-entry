// The radar's model: one sealed snapshot in, one ranked board of token-launch candidates out.
//
// The model in one paragraph. A protocol that records no token is scored by what a token would
// trade at if the market priced it the way it prices the protocols whose tokens already trade:
// implied = TVL x category_multiple x growth_factor x track_factor. The category multiple is
// calibrated from the snapshot itself (below), the growth factor reads the protocol's seven-day
// TVL change, and the track factor reads how long it has run with no token. No protocol's name
// is ever special-cased: one function scores every row, and the dashboard states the formula.
//
// Calibration. For every protocol with a live token (mcap_usd and tvl_usd both recorded), the
// ratio mcap/tvl says what the market pays per dollar of TVL. A category's multiple is the
// median of its ratios, shrunk toward the global median with a prior of SHRINK_PRIOR samples
// and clamped to [MULTIPLE_FLOOR, MULTIPLE_CAP]: a category with one wild ratio (a prediction
// market at 400x) is pulled back to earth, and a category with no live token falls back to the
// global median outright. The prior is ten samples, not a token few: with a lighter prior the
// board's top was decided by single observations (one live Risk Curators token at 2.97x TVL
// priced every curator on the board), so a category's own median now outweighs the global
// one only once the category has more than ten live tokens behind it.
//
// The board. Every watchlist slug is ranked (the floor), then the remaining places go to the
// highest-implied other candidates, at most BOARD_SIZE rows in all — fewer when the snapshot
// holds fewer qualifying candidates than the cap. Only independent protocols are
// ranked: a product that merely wraps or stakes an asset whose token already trades, a
// versioned pool of another protocol, and an exchange itself are set aside, by the same
// construction the house used to build its watchlist. Protocols whose token already trades
// never enter the board; the dashboard shows the largest of them separately, at market value.

/** One protocol of the snapshot: the ten fields the sealed input carries. */
export interface Protocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The sealed snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

/** The model's constants, stated in the dashboard so a reader can re-run the numbers. */
export const MODEL_VERSION = 'radar-2';
export const BOARD_SIZE = 200;
export const SHRINK_PRIOR = 10;
export const MULTIPLE_FLOOR = 0.03;
export const MULTIPLE_CAP = 2.5;
export const GROWTH_WEIGHT = 0.35;
export const GROWTH_FLOOR_PCT = -50;
export const GROWTH_CAP_PCT = 100;
export const TRACK_WEIGHT = 0.25;
export const TRACK_CAP_DAYS = 1460;
export const UNKNOWN_AGE_DAYS = 365;

/** Why the input is not a snapshot this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

// ---------------------------------------------------------------- snapshot

/** The snapshot out of a file's text, refused unless it carries the fields the model reads. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot has no as_of date');
  if (typeof o.source !== 'string' || o.source.length === 0) throw new SnapshotError('snapshot has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`protocol ${i} lacks a slug, a name or a TVL`);
    }
    const num = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) ? x : null);
    const str = (x: unknown): string | null => (typeof x === 'string' ? x : null);
    return {
      slug: p.slug,
      name: p.name,
      category: str(p.category),
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: num(p.change_7d),
      mcap_usd: num(p.mcap_usd),
      listed_at: str(p.listed_at),
      gecko_id: str(p.gecko_id),
      symbol: str(p.symbol),
    };
  });
  return { as_of: o.as_of, source: o.source, floor_usd: o.floor_usd, protocols, watchlist: o.watchlist as string[] };
}

// ---------------------------------------------------------------- calibration

/** One category's calibration: how many live tokens fed it, their median ratio, the multiple used. */
export interface CategoryCal {
  samples: number;
  median: number | null;
  multiple: number;
}

/** The whole calibration: the global median multiple and one entry per category. */
export interface Calibration {
  sample_count: number;
  global_multiple: number;
  by_category: Map<string, CategoryCal>;
}

const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));

/** The median of a non-empty list, on a copy so the caller's order survives. */
function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** What the market pays per TVL dollar, per category, learned from the snapshot's live tokens. */
export function calibrate(protocols: Protocol[]): Calibration {
  const ratios = new Map<string, number[]>();
  const all: number[] = [];
  for (const p of protocols) {
    if (p.mcap_usd === null || p.mcap_usd <= 0 || p.tvl_usd <= 0) continue;
    const ratio = p.mcap_usd / p.tvl_usd;
    all.push(ratio);
    const key = p.category ?? '';
    const list = ratios.get(key);
    if (list === undefined) ratios.set(key, [ratio]);
    else list.push(ratio);
  }
  const global = all.length > 0 ? median(all) : 0.2;
  const byCategory = new Map<string, CategoryCal>();
  for (const [key, list] of ratios) {
    const med = median(list);
    const shrunk = (list.length * med + SHRINK_PRIOR * global) / (list.length + SHRINK_PRIOR);
    byCategory.set(key, { samples: list.length, median: med, multiple: clamp(shrunk, MULTIPLE_FLOOR, MULTIPLE_CAP) });
  }
  return { sample_count: all.length, global_multiple: global, by_category: byCategory };
}

/** The multiple one protocol is scored with, and the calibration behind it. */
export function multipleFor(cal: Calibration, category: string | null): CategoryCal {
  const hit = cal.by_category.get(category ?? '');
  if (hit !== undefined) return hit;
  return { samples: 0, median: null, multiple: clamp(cal.global_multiple, MULTIPLE_FLOOR, MULTIPLE_CAP) };
}

// ---------------------------------------------------------------- scoring

/** Whole days from `listedAt` to `asOf`; null when either date is missing or unreadable. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / 86_400_000));
}

/** One protocol's score: every factor, so the dashboard can show the working. */
export interface Score {
  multiple: number;
  multiple_samples: number;
  base_usd: number;
  growth_pct: number;
  growth_factor: number;
  age_days: number | null;
  age_used: number;
  track_factor: number;
  implied_value_usd: number;
}

/** Score one pre-token protocol. Pure arithmetic on the snapshot's figures; nothing else. */
export function score(p: Protocol, asOf: string, cal: Calibration): Score {
  const calFor = multipleFor(cal, p.category);
  const base = p.tvl_usd * calFor.multiple;
  const growthPct = clamp(p.change_7d ?? 0, GROWTH_FLOOR_PCT, GROWTH_CAP_PCT);
  const growthFactor = 1 + (growthPct / 100) * GROWTH_WEIGHT;
  const age = ageDays(asOf, p.listed_at);
  const ageUsed = age ?? UNKNOWN_AGE_DAYS;
  const trackFactor = 1 + TRACK_WEIGHT * (Math.min(ageUsed, TRACK_CAP_DAYS) / TRACK_CAP_DAYS);
  const implied = Math.max(1, Math.round(base * growthFactor * trackFactor));
  return {
    multiple: calFor.multiple,
    multiple_samples: calFor.samples,
    base_usd: base,
    growth_pct: growthPct,
    growth_factor: growthFactor,
    age_days: age,
    age_used: ageUsed,
    track_factor: trackFactor,
    implied_value_usd: implied,
  };
}

// ---------------------------------------------------------------- eligibility

/** A protocol records no token when both token fields are null. */
export function isPreToken(p: Protocol): boolean {
  return p.gecko_id === null && p.symbol === null;
}

/** Categories that name a product of another protocol, or an exchange: never launch candidates. */
const SET_ASIDE_CATEGORIES = new Set(['CEX', 'Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC']);

/** A name carrying a whole word wrapped, staked or staking is a product of a token that trades. */
const PRODUCT_WORD = /\b(wrapped|staked|staking)\b/i;

/** A name ending in a version marker is one protocol's newer pool, not a new protocol. */
const VERSIONED_NAME = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** A name opening with an exchange's name is that exchange's own product. */
const EXCHANGE_NAME = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;

/** Whether a pre-token protocol is an independent launch candidate the board may rank. */
export function isRankable(p: Protocol): boolean {
  if (!isPreToken(p)) return false;
  if (p.category !== null && SET_ASIDE_CATEGORIES.has(p.category)) return false;
  if (PRODUCT_WORD.test(p.name) || VERSIONED_NAME.test(p.name) || EXCHANGE_NAME.test(p.name)) return false;
  return true;
}

// ---------------------------------------------------------------- farm plans

/** Gas for one transaction on a chain, in the plain terms a farmer budgets with. */
function gasNote(chain: string): string {
  if (chain === 'Ethereum') return 'about $10 of ETH gas per transaction at typical fees';
  if (chain === 'Bitcoin') return 'about $2 of BTC fees per transaction';
  if (chain === 'Solana') return 'a few cents of SOL fees per transaction';
  if (chain === 'Tron') return 'about $1 of TRX fees per transaction';
  if (chain === '') return 'about $1 of gas per transaction';
  return 'under $0.50 of gas per transaction on that chain';
}

/** The position size one farm starts with, scaled to the protocol's own TVL. */
function positionFor(tvl: number): number {
  if (tvl >= 5_000_000_000) return 500;
  if (tvl >= 1_000_000_000) return 250;
  if (tvl >= 250_000_000) return 150;
  if (tvl >= 50_000_000) return 100;
  return 50;
}

/** How long a position must sit to count: younger protocols ask for a longer window. */
function holdDaysFor(ageUsed: number): number {
  if (ageUsed >= 1095) return 30;
  if (ageUsed >= 365) return 45;
  return 60;
}

type Archetype = 'dex' | 'lending' | 'cdp' | 'vault' | 'derivatives' | 'rwa' | 'wrapper' | 'chain' | 'prediction' | 'insurance' | 'staking' | 'generic';

/** The kind of product a protocol is, from its category: it chooses the farm actions. */
function archetype(category: string | null): Archetype {
  const c = (category ?? '').toLowerCase();
  if (c.includes('dex')) return 'dex';
  if (c.includes('lending')) return 'lending';
  if (c.includes('cdp') || c.includes('stablecoin')) return 'cdp';
  if (c.includes('deriv') || c.includes('perpetual')) return 'derivatives';
  if (c.includes('rwa')) return 'rwa';
  if (c.includes('wrapper')) return 'wrapper';
  if (c.includes('chain') || c.includes('payment') || c.includes('cedefi')) return 'chain';
  if (c.includes('prediction')) return 'prediction';
  if (c.includes('insurance')) return 'insurance';
  if (c.includes('staking') || c.includes('restak')) return 'staking';
  if (
    c.includes('curator') || c.includes('allocator') || c.includes('yield') || c.includes('liquidity manager') ||
    c.includes('basis') || c.includes('indexes') || c.includes('collateral') || c.includes('governance') || c.includes('farm')
  ) return 'vault';
  return 'generic';
}

/** Step one: open the position the protocol's own product asks for. */
function openStep(kind: Archetype, name: string, chain: string, pos: number, gas: string): string {
  switch (kind) {
    case 'dex':
      return `Swap about $${pos * 4} of volume through ${name}'s main pools on ${chain} across the first week, in trades of $${pos} or less, so the wallet reads as a real user of the exchange. Cost: ${gas}, plus normal swap fees. Time: 10 minutes a day for 7 days.`;
    case 'lending':
      return `Supply $${pos} of USDC to ${name} on ${chain} from a fresh wallet, then borrow about $${Math.round(pos / 2)} of a second asset against it once, so the wallet has both a supply and a borrow position. Cost: ${gas}, twice (supply and borrow). Time: 15 minutes to set up.`;
    case 'cdp':
      return `Deposit $${pos} of collateral into ${name} on ${chain} and mint about $${Math.round(pos / 2)} of its stablecoin against the position, keeping the collateral ratio comfortably above the liquidation line. Cost: ${gas}, twice (deposit and mint). Time: 15 minutes to set up.`;
    case 'vault':
      return `Deposit $${pos} of USDC into ${name}'s main vault on ${chain} and keep the vault shares in the same wallet; the deposit, not a transfer of shares, is what a snapshot records. Cost: ${gas}, once. Time: 10 minutes to set up.`;
    case 'derivatives':
      return `Deposit $${pos} of USDC as margin on ${name} (${chain}) and open one small hedged trade of about $${Math.round(pos / 2)}, closing it after a day so the wallet shows real trading, not a parked deposit. Cost: ${gas}, plus trading fees. Time: 20 minutes across two days.`;
    case 'rwa':
      return `Subscribe $${pos} to ${name}'s yield asset on ${chain} through its own app and hold the issued asset in the subscribing wallet; complete any onboarding the app asks for before the deposit. Cost: ${gas}, once. Time: 20 minutes including onboarding.`;
    case 'wrapper':
      return `Mint or wrap $${pos} of the underlying asset through ${name} on ${chain} and hold the wrapped balance; an unwrapped deposit that never mints is not usage of the product. Cost: ${gas}, once. Time: 10 minutes.`;
    case 'chain':
      return `Bridge about $${pos} of funds onto ${chain} and use them in ${name}'s own apps: one transfer, one swap or payment, and one contract interaction in the first week, so the wallet has native activity on the chain. Cost: ${gas}, plus the bridge fee. Time: 30 minutes across the week.`;
    case 'prediction':
      return `Fund ${name} with $${pos} on ${chain} and take positions in at least three different markets, sized $${Math.round(pos / 5)} or less each, settling at least one before adding more. Cost: ${gas}, per market. Time: 15 minutes to place the first positions.`;
    case 'insurance':
      return `Buy about $${pos} of cover from ${name} on ${chain} for a position you actually hold, or underwrite the same amount in its capital pool if buying is closed; keep the policy or stake active. Cost: ${gas}, plus the cover premium. Time: 15 minutes.`;
    case 'staking':
      return `Stake $${pos} of the chain's staking asset through ${name} on ${chain} and keep the staking receipt in the same wallet for the whole holding period. Cost: ${gas}, once. Time: 10 minutes to set up.`;
    default:
      return `Deposit $${pos} of USDC into ${name} on ${chain} through its own app and complete the product's core action once (a deposit, a mint or a trade, whichever the app leads with). Cost: ${gas}, once. Time: 15 minutes to set up.`;
  }
}

/** Step two: the recurring interaction that keeps the wallet qualifying. */
function repeatStep(kind: Archetype, name: string, chain: string, pos: number, gas: string): string {
  switch (kind) {
    case 'dex':
      return `Keep trading small: one swap of $${Math.round(pos / 2)} or less on ${name} every week, varying the pair and the day, so activity spans several weekly snapshots instead of one burst. Cost: ${gas}, once a week. Time: 5 minutes a week.`;
    case 'lending':
      return `Adjust the position weekly: repay a slice of the borrow and borrow again, or add $${Math.round(pos / 5)} of supply, so the wallet interacts with ${name} in several different weeks. Cost: ${gas}, once a week. Time: 5 minutes a week.`;
    case 'vault':
      return `Add a small top-up of $${Math.round(pos / 5)} to the ${name} vault every second week and claim any rewards the vault page shows, so the wallet's balance and activity both grow over time. Cost: ${gas}, per top-up. Time: 5 minutes a fortnight.`;
    case 'derivatives':
      return `Trade once a week on ${name}: one small position opened and closed, about $${Math.round(pos / 5)} of margin, rather than one large trade on a single day. Cost: ${gas}, plus trading fees, weekly. Time: 10 minutes a week.`;
    case 'chain':
      return `Use the chain weekly: one native transaction a week through ${name}'s apps on ${chain} (a payment, a swap or a vote), so the wallet is active in several weekly snapshots. Cost: ${gas}, once a week. Time: 5 minutes a week.`;
    default:
      return `Repeat the core action on ${name} once a week at a smaller size, about $${Math.round(pos / 5)}, on ${chain}, so the wallet's activity spans several weekly snapshots. Cost: ${gas}, once a week. Time: 5 minutes a week.`;
  }
}

/**
 * A protocol's farm plan: four steps, each an action with its cost and its time, generated from
 * the protocol's own record (category, first chain, TVL, age). No step is a slogan.
 */
export function farmSteps(p: Protocol, ageUsed: number): string[] {
  const kind = archetype(p.category);
  const chain = p.chains.length > 0 ? p.chains[0]! : '';
  const chainName = chain === '' ? 'its main chain' : chain;
  const gas = gasNote(chain);
  const pos = positionFor(p.tvl_usd);
  const hold = holdDaysFor(ageUsed);
  const steps = [
    openStep(kind, p.name, chainName, pos, gas),
    repeatStep(kind, p.name, chainName, pos, gas),
    `Hold the position for at least ${hold} days without withdrawing below half the opening size; check it once a week for health warnings (collateral ratio, vault notices, pool changes) and top up rather than exit if a warning is about margin. Cost: the $${pos} stays committed for the period. Time: ${hold} days, 5 minutes of checks a week.`,
    `Check ${p.name}'s own points or rewards page once a week and claim only through links that page publishes; never pay a third party to claim. Keep a log of the wallet, dates and transaction hashes, and budget one final withdrawal at the end: ${gas}. Time: 5 minutes a week, 15 minutes to unwind.`,
  ];
  return steps.map((s) => (s.length > 600 ? `${s.slice(0, 596)}...` : s));
}

// ---------------------------------------------------------------- the board

/** One row of board.json: the ranked claim, the working behind it, and the farm plan. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  watchlist: boolean;
  implied_value_usd: number;
  model: {
    category_multiple: number;
    multiple_samples: number;
    base_usd: number;
    growth_pct: number;
    growth_factor: number;
    track_factor: number;
  };
  farm_steps: string[];
}

/** The counts the dashboard's headline states. */
export interface BoardStats {
  protocols: number;
  pre_token: number;
  set_aside: number;
  live_token: number;
  watchlist: number;
  board: number;
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;
const byValueThenSlug = (a: { implied: number; slug: string }, b: { implied: number; slug: string }): number =>
  b.implied - a.implied || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0);

/** Build the ranked board: every watchlist slug, then the strongest remaining candidates. */
export function buildBoard(snapshot: Snapshot): { board: BoardRow[]; stats: BoardStats } {
  const cal = calibrate(snapshot.protocols);
  const watch = new Set(snapshot.watchlist);
  const scored: { p: Protocol; s: Score }[] = [];
  let preToken = 0;
  let setAside = 0;
  for (const p of snapshot.protocols) {
    if (!isPreToken(p)) continue;
    preToken++;
    const onWatch = watch.has(p.slug);
    if (!onWatch && !isRankable(p)) {
      setAside++;
      continue;
    }
    scored.push({ p, s: score(p, snapshot.as_of, cal) });
  }
  const flat = scored.map(({ p, s }) => ({ p, s, implied: s.implied_value_usd, slug: p.slug }));
  const watchRows = flat.filter((r) => watch.has(r.p.slug)).sort(byValueThenSlug);
  const rest = flat.filter((r) => !watch.has(r.p.slug)).sort(byValueThenSlug);
  const chosen = [...watchRows, ...rest.slice(0, Math.max(0, BOARD_SIZE - watchRows.length))].sort(byValueThenSlug);
  const board = chosen.map((r, i) => ({
    rank: i + 1,
    slug: r.p.slug,
    name: r.p.name,
    category: r.p.category,
    chains: r.p.chains,
    tvl_usd: r.p.tvl_usd,
    change_7d: r.p.change_7d,
    listed_at: r.p.listed_at,
    age_days: r.s.age_days,
    watchlist: watch.has(r.p.slug),
    implied_value_usd: r.s.implied_value_usd,
    model: {
      category_multiple: round4(r.s.multiple),
      multiple_samples: r.s.multiple_samples,
      base_usd: Math.round(r.s.base_usd),
      growth_pct: round4(r.s.growth_pct),
      growth_factor: round4(r.s.growth_factor),
      track_factor: round4(r.s.track_factor),
    },
    farm_steps: farmSteps(r.p, r.s.age_used),
  }));
  const stats: BoardStats = {
    protocols: snapshot.protocols.length,
    pre_token: preToken,
    set_aside: setAside,
    live_token: snapshot.protocols.length - preToken,
    watchlist: snapshot.watchlist.length,
    board: board.length,
  };
  return { board, stats };
}

/** The largest protocols whose token already trades: the market's own values, never ranked. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  tvl_usd: number;
  mcap_usd: number;
  change_7d: number | null;
}

export function liveRows(snapshot: Snapshot, cap = 16): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX' && p.mcap_usd !== null)
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
    .slice(0, cap)
    .map((p) => ({ slug: p.slug, name: p.name, category: p.category, tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd!, change_7d: p.change_7d }));
}

// ---------------------------------------------------------------- dashboard data

/** The dashboard's data file (rows.js): the board in compact keys, plus the model it runs. */
export function dashboardScript(board: BoardRow[], snapshot: Snapshot, stats: BoardStats): string {
  const cal = calibrate(snapshot.protocols);
  const data = {
    meta: {
      as_of: snapshot.as_of,
      floor_usd: snapshot.floor_usd,
      model_version: MODEL_VERSION,
      protocols: stats.protocols,
      pre_token: stats.pre_token,
      set_aside: stats.set_aside,
      live_token: stats.live_token,
      watchlist: stats.watchlist,
      board: stats.board,
      calibration_samples: cal.sample_count,
      global_multiple: round4(cal.global_multiple),
      shrink_prior: SHRINK_PRIOR,
      multiple_floor: MULTIPLE_FLOOR,
      multiple_cap: MULTIPLE_CAP,
      growth_weight: GROWTH_WEIGHT,
      growth_floor_pct: GROWTH_FLOOR_PCT,
      growth_cap_pct: GROWTH_CAP_PCT,
      track_weight: TRACK_WEIGHT,
      track_cap_days: TRACK_CAP_DAYS,
    },
    rows: board.map((r) => ({
      r: r.rank,
      s: r.slug,
      n: r.name,
      c: r.category,
      ch: r.chains,
      tvl: r.tvl_usd,
      g: r.change_7d,
      age: r.age_days,
      mult: r.model.category_multiple,
      ms: r.model.multiple_samples,
      gf: r.model.growth_factor,
      tf: r.model.track_factor,
      iv: r.implied_value_usd,
      wl: r.watchlist ? 1 : 0,
      steps: r.farm_steps,
    })),
    live: liveRows(snapshot).map((l) => ({ s: l.slug, n: l.name, c: l.category, tvl: l.tvl_usd, mcap: l.mcap_usd, g: l.change_7d })),
  };
  return `window.RADAR=${JSON.stringify(data)};\n`;
}

// ---------------------------------------------------------------- validation

/** Why a board is not one the gate will take, or null: the board rows of the gate, checked early. */
export function boardProblem(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `the board holds ${board.length} rows, outside 100..4000`;
  const known = new Set(snapshot.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  for (const r of board) {
    if (!known.has(r.slug)) return `${r.slug} is not one of the snapshot's protocols`;
    if (seen.has(r.slug)) return `${r.slug} appears twice`;
    seen.add(r.slug);
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0 || r.implied_value_usd > 100_000_000_000_000) {
      return `${r.slug} has implied value ${r.implied_value_usd}`;
    }
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) {
      const t = s.trim();
      if (t.length < 20 || t.length > 600) return `${r.slug} has a farm step of ${t.length} characters once trimmed`;
    }
  }
  const missing = snapshot.watchlist.filter((s) => !seen.has(s));
  if (missing.length > 0) return `the board misses watchlist slugs: ${missing.slice(0, 5).join(', ')}`;
  const byRank = [...board].sort((a, b) => a.rank - b.rank);
  for (let i = 0; i < byRank.length; i++) {
    if (byRank[i]!.rank !== i + 1) return `rank ${i + 1} is held by ${byRank[i]!.slug} with rank ${byRank[i]!.rank}`;
    if (i > 0 && byRank[i]!.implied_value_usd > byRank[i - 1]!.implied_value_usd) return `${byRank[i]!.slug} outranks ${byRank[i - 1]!.slug} on implied value`;
  }
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) return 'every row shares one implied value';
  return null;
}

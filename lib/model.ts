// Token launch radar model: one sealed DefiLlama snapshot in, one ranked board out.
//
// The board ranks protocols that record no token yet. A protocol's implied value is what a token
// launch would be worth if its record stayed as it is, derived only from the snapshot's own figures:
//
//   implied = tvl_usd x category_multiple x growth_multiplier x maturity_multiplier x breadth_multiplier
//
// - category_multiple: the median market-cap/TVL ratio of the snapshot's live-token protocols in the
//   same category (the market's own pricing of comparable protocols that already trade). A category
//   with fewer than 3 live samples falls back to the global median. Clamped to [0.02, 2.0].
// - growth_multiplier: 1 + clamp(change_7d, -50, 100) / 100 x 0.6. Missing change counts as 0.
// - maturity_multiplier: 0.55 + 0.45 x min(age_days, 1460) / 1460, age from listed_at to as_of.
//   An unknown age counts as 730 days (the middle of the range).
// - breadth_multiplier: 1 + min(chains - 1, 9) x 0.02, so a protocol live on more chains carries a
//   little more launch weight, capped at +18%.
//
// No protocol name is special-cased. Protocols whose token already trades are never ranked; they are
// listed apart with the market's own market cap. The snapshot's watchlist is a floor: every watchlist
// slug is on the board, and the board adds the strongest pre-token protocols below the floor.

export interface SnapshotProtocol {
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

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export interface ModelConstants {
  growth_weight: number;
  growth_floor: number;
  growth_cap: number;
  maturity_floor: number;
  maturity_range: number;
  maturity_days: number;
  unknown_age_days: number;
  breadth_step: number;
  breadth_cap_chains: number;
  multiple_floor: number;
  multiple_cap: number;
  min_category_samples: number;
}

export const MODEL: ModelConstants = {
  growth_weight: 0.6,
  growth_floor: -50,
  growth_cap: 100,
  maturity_floor: 0.55,
  maturity_range: 0.45,
  maturity_days: 1460,
  unknown_age_days: 730,
  breadth_step: 0.02,
  breadth_cap_chains: 9,
  multiple_floor: 0.02,
  multiple_cap: 2.0,
  min_category_samples: 3,
};

export const MODEL_VERSION = 'radar-2';

/** How many rows the board carries in all (the watchlist is always inside). */
export const BOARD_ROWS = 300;

/** How many live-token protocols the dashboard's separate "already trades" strip carries. */
export const LIVE_ROWS = 24;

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
    growth_multiplier: number;
    maturity_multiplier: number;
    breadth_multiplier: number;
  };
  farm_steps: string[];
}

export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  model: ModelConstants;
  global_multiple: number;
  category_multiples: Record<string, number>;
  protocol_count: number;
  watchlist_size: number;
  board_size: number;
  rows: BoardRow[];
  live: LiveRow[];
}

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;
const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;
const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** A protocol records no token when all three token fields are null. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCLUDED_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];

/** The watchlist's own product rule, applied at every size: not a wrapped, staked or bridged product. */
export function isRankable(p: SnapshotProtocol): boolean {
  if (!isPreToken(p)) return false;
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return false;
  if (VERSIONED.test(p.name) || WRAPPED_WORD.test(p.name)) return false;
  if (EXCHANGE_PREFIXES.some((x) => p.name.startsWith(x))) return false;
  return true;
}

/** Median mcap/TVL per category from the snapshot's live-token protocols, plus the global median. */
export function categoryMultiples(snapshot: Snapshot, model: ModelConstants = MODEL): { global: number; byCategory: Map<string, number> } {
  const all: number[] = [];
  const perCategory = new Map<string, number[]>();
  for (const p of snapshot.protocols) {
    if (p.mcap_usd === null || p.tvl_usd <= 0) continue;
    const ratio = p.mcap_usd / p.tvl_usd;
    if (!Number.isFinite(ratio) || ratio <= 0) continue;
    all.push(ratio);
    const key = p.category ?? 'Uncategorized';
    const list = perCategory.get(key) ?? [];
    list.push(ratio);
    perCategory.set(key, list);
  }
  const global = all.length > 0 ? clamp(median(all), model.multiple_floor, model.multiple_cap) : 0.2;
  const byCategory = new Map<string, number>();
  for (const [key, list] of perCategory) {
    if (list.length >= model.min_category_samples) byCategory.set(key, clamp(median(list), model.multiple_floor, model.multiple_cap));
  }
  return { global, byCategory };
}

export interface Valuation {
  implied: number;
  categoryMultiple: number;
  growthMultiplier: number;
  maturityMultiplier: number;
  breadthMultiplier: number;
  age: number | null;
}

export function valueProtocol(p: SnapshotProtocol, asOf: string, multiples: { global: number; byCategory: Map<string, number> }, model: ModelConstants = MODEL): Valuation {
  const age = ageDays(asOf, p.listed_at);
  const categoryMultiple = multiples.byCategory.get(p.category ?? 'Uncategorized') ?? multiples.global;
  const growthPct = clamp(typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : 0, model.growth_floor, model.growth_cap);
  const growthMultiplier = 1 + (growthPct / 100) * model.growth_weight;
  const ageForModel = age ?? model.unknown_age_days;
  const maturityMultiplier = model.maturity_floor + (Math.min(ageForModel, model.maturity_days) / model.maturity_days) * model.maturity_range;
  const breadthMultiplier = 1 + Math.min(Math.max(p.chains.length - 1, 0), model.breadth_cap_chains) * model.breadth_step;
  const implied = Math.max(1, Math.round(p.tvl_usd * categoryMultiple * growthMultiplier * maturityMultiplier * breadthMultiplier));
  return { implied, categoryMultiple, growthMultiplier, maturityMultiplier, breadthMultiplier, age };
}

function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 250;
  if (p.tvl_usd >= 1_000_000_000) return 150;
  if (p.tvl_usd >= 100_000_000) return 100;
  if (p.tvl_usd >= 10_000_000) return 50;
  return 25;
}

function holdDaysFor(age: number | null): number {
  if (age === null) return 45;
  if (age < 180) return 60;
  if (age < 365) return 45;
  if (age < 730) return 30;
  return 21;
}

function firstChain(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

function coreAction(p: SnapshotProtocol, capital: number): string {
  const c = (p.category ?? '').toLowerCase();
  const chain = firstChain(p);
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp')) return `Supply $${capital} of USDC on ${name} (${chain}) and borrow a small amount against it so both sides of the market see your wallet.`;
  if (c.includes('dex')) return `Add $${capital} to ${name}'s deepest pool on ${chain}, then make two or three swaps through it so the wallet reads as a real user.`;
  if (c.includes('yield') || c.includes('allocator') || c.includes('curator')) return `Deposit $${capital} into a ${name} vault on ${chain} and keep the vault shares in the same wallet.`;
  if (c.includes('derivative') || c.includes('perpetual') || c.includes('basis')) return `Deposit $${capital} of margin on ${name} and open one small, hedged position; close and reopen it once a week.`;
  if (c.includes('restak') || c.includes('staking')) return `Stake $${capital} of the staking asset through ${name} on ${chain} and hold the receipt token without wrapping it further.`;
  if (c.includes('rwa')) return `Mint $${capital} of ${name}'s yield asset on ${chain} and hold it in the farming wallet.`;
  if (c.includes('stable')) return `Mint or buy $${capital} of ${name}'s stable asset on ${chain} and use it in one of its own pools.`;
  if (c.includes('prediction')) return `Fund the wallet with $${capital} and take one small position in a ${name} market; settle it rather than leaving it idle.`;
  if (c.includes('insurance') || c.includes('cover')) return `Buy $${capital} of cover on ${name} (${chain}) and let the policy run its full term.`;
  if (c.includes('bridge')) return `Bridge $${capital} through ${name} to ${chain} and put the bridged funds to work in its app instead of bridging straight back.`;
  if (c.includes('index')) return `Buy $${capital} of ${name}'s index token on ${chain} and hold it through at least one rebalance.`;
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open in the same wallet.`;
}

/** Six concrete steps per protocol, each with its cost and time, derived from the protocol's own record. */
export function farmSteps(p: SnapshotProtocol, age: number | null): string[] {
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const chain = firstChain(p);
  const gas = capital >= 150 ? 8 : capital >= 50 ? 4 : 2;
  const steps = [
    `Start a fresh wallet for ${p.name} only, fund it with $${capital + 10} on ${chain}, and write the seed phrase on paper offline. Cost: under $3 of gas to fund. Time: 5 minutes.`,
    `${coreAction(p, capital)} Cost: $${capital} of capital plus about $${gas} of gas. Time: 15 minutes to set up.`,
    `Repeat one qualifying action every week (a deposit, swap, borrow or vote) from the same wallet so the history is unbroken. Cost: about $2 of gas a week. Time: 10 minutes a week.`,
    `Hold the position for at least ${hold} days; airdrop snapshots usually sample more than one date, and ${p.name} has run ${age === null ? 'long enough' : `${age} days`} with no token recorded. Cost: the $${capital} stays in the position. Time: ${hold} days.`,
    `Check ${p.name}'s own site and docs weekly for a points page, testnet or claim checker, and only ever claim from links the protocol itself publishes. Cost: nothing to check; never pay a fee to claim. Time: 10 minutes a week.`,
    `Keep a farm log with the wallet address, entry date, amounts and transaction hashes, so the position can be repeated, topped up or unwound cleanly. Cost: nothing but the log. Time: 5 minutes.`,
  ];
  return steps.map((s) => (s.length > 600 ? `${s.slice(0, 596)}...` : s));
}

export function buildBoard(snapshot: Snapshot, model: ModelConstants = MODEL): BoardRow[] {
  const multiples = categoryMultiples(snapshot, model);
  const watchlist = new Set(snapshot.watchlist);
  const index = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const valued = new Map<string, { p: SnapshotProtocol; v: Valuation }>();
  const consider = (p: SnapshotProtocol): void => {
    if (!valued.has(p.slug)) valued.set(p.slug, { p, v: valueProtocol(p, snapshot.as_of, multiples, model) });
  };
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) consider(p);
  }
  for (const p of snapshot.protocols) {
    if (isRankable(p)) consider(p);
  }
  const sorted = [...valued.values()].sort((a, b) => b.v.implied - a.v.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  const kept = sorted.slice(0, BOARD_ROWS);
  const keptSlugs = new Set(kept.map((k) => k.p.slug));
  for (const slug of snapshot.watchlist) {
    if (!keptSlugs.has(slug) && valued.has(slug)) kept.push(valued.get(slug)!);
  }
  kept.sort((a, b) => b.v.implied - a.v.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  return kept.map((k, i) => ({
    rank: i + 1,
    slug: k.p.slug,
    name: k.p.name,
    category: k.p.category,
    chains: k.p.chains,
    tvl_usd: k.p.tvl_usd,
    change_7d: k.p.change_7d,
    listed_at: k.p.listed_at,
    age_days: k.v.age,
    watchlist: watchlist.has(k.p.slug),
    implied_value_usd: k.v.implied,
    model: {
      category_multiple: round4(k.v.categoryMultiple),
      growth_multiplier: round4(k.v.growthMultiplier),
      maturity_multiplier: round4(k.v.maturityMultiplier),
      breadth_multiplier: round4(k.v.breadthMultiplier),
    },
    farm_steps: farmSteps(k.p, k.v.age),
  }));
}

export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_ROWS)
    .map((p) => ({ slug: p.slug, name: p.name, category: p.category, chains: p.chains, tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd, change_7d: p.change_7d }));
}

export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const board = buildBoard(snapshot, model);
  const multiples = categoryMultiples(snapshot, model);
  const category_multiples: Record<string, number> = {};
  for (const key of [...multiples.byCategory.keys()].sort()) category_multiples[key] = round4(multiples.byCategory.get(key)!);
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    model,
    global_multiple: round4(multiples.global),
    category_multiples,
    protocol_count: snapshot.protocols.length,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    rows: board,
    live: liveRows(snapshot),
  };
  return { board, radar };
}

export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return { as_of: o.as_of, source: o.source, floor_usd: o.floor_usd, protocols, watchlist: o.watchlist as string[] };
}

/** The gate's board rules, checked locally so a refused board never reaches the output. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `the board holds ${board.length} rows, outside 100..4000`;
  const slugs = new Set(board.map((r) => r.slug));
  if (slugs.size !== board.length) return 'the board repeats a slug';
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slugs: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) return 'every row shares one implied value: not a ranking';
  for (const r of board) {
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0 || r.implied_value_usd > 100_000_000_000_000) return `${r.slug} has implied value ${r.implied_value_usd}`;
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) {
      const t = s.trim();
      if (t.length < 20 || t.length > 600) return `${r.slug} has a farm step of ${t.length} characters`;
    }
  }
  return null;
}

export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}

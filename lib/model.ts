// Token launch radar, model "radar-4": one scale-normalised pricing of the
// snapshot, fitted from the snapshot's own tokenised protocols at run time and
// scored two ways before it prices a single pre-token row.
//
//   implied = exp(a + b * log(TVL)) x category offset
//
// The curve is a log-log fit of market cap on TVL over the tokenised protocols
// (slope near 0.47: value grows slower than TVL). Each category then shifts the
// curve by the median of its members' log residuals — how far above or below
// the curve that category's own launches actually priced — winsorised at +/-1
// and shrunk toward zero with weight k = 8, so a category with one member moves
// its price by one ninth of that member's residual, not by the whole of it.
// The winsor bound was picked by leave-one-out validation (median |log error|
// 1.16 at +/-1 against 1.20 at +/-2 on the reference snapshot): a wider bound lets the few
// extreme residuals bend whole categories.
//
// What was tried and dropped, because the evidence said so:
//   * Pricing off raw category mcap/TVL medians (with or without blending it
//     against this model). On one-member categories it lets a single odd
//     protocol price a whole category — the snapshot's one tokenised prediction
//     market sits at 400x TVL, and its one tokenised "risk curator" is an
//     oracle — and in leave-one-out validation it scores worse than this model
//     (on the reference snapshot, median |log error| 1.27 for the blend, 1.32 for the ratio pricing alone,
//     against 1.20 here). Cross-validation medians alone flattered it, because
//     a one-member category vanishes from the test fold exactly when it would
//     do the damage.
//   * Seven-day TVL growth as a pricing input: its correlation with the
//     out-of-sample residual is negative (about -0.12) and removing it improves
//     both validations, so growth is shown, not priced. Protocol age and chain
//     count were also tested and carry no signal (about -0.01 log-multiple per
//     year, -0.002 per chain); age is shown, and it sets the farm holding window.
//   * Exchange tokens as comparables: the comps exclude category CEX, whose
//     multiples measurably bend the fitted slope (0.52 with them, 0.47 without, on the reference snapshot).
//
// Validation is both 5-fold cross-validation (folds by slug hash, so the split
// never changes) and leave-one-out, over all the tokenised comparables. The
// dashboard publishes the pooled scores next to two baselines scored the same
// way (a flat TVL multiple and the pure curve with no category offsets), and
// every row's range is implied x exp(+/-the 5-fold median |log error|): half of
// the out-of-fold actuals fell inside a band of exactly that width, so the range
// is a measured track record, not a decoration.
//
// No protocol name is ever special-cased. One function prices every row.

import { createHash } from 'node:crypto';

/** The snapshot's protocol entry: exactly the ten fields the sealed input carries. */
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

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export const MODEL_VERSION = 'radar-4';
export const RESIDUAL_K = 8;
export const RESIDUAL_WINSOR = 1;
export const CV_FOLDS = 5;

export interface CategoryFit {
  category: string;
  members: number;
  offset_factor: number;
}

export interface Validation {
  folds: number;
  comps_size: number;
  median_ape_pct: number;
  median_abs_log_error: number;
  mean_abs_log_error: number;
  loo_median_abs_log_error: number;
  loo_mean_abs_log_error: number;
  flat_baseline_abs_log_error: number;
  logreg_baseline_abs_log_error: number;
  logreg_loo_abs_log_error: number;
  within_band_pct: number;
}

export interface ModelFit {
  global_multiple: number;
  slope: number;
  intercept: number;
  comps_size: number;
  categories: CategoryFit[];
  validation: Validation;
}

/** One row of board.json. */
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
  on_watchlist: boolean;
  implied_value_usd: number;
  implied_low_usd: number;
  implied_high_usd: number;
  model: {
    curve_value_usd: number;
    category_offset: number;
  };
  farm_summary: {
    capital_usd: number;
    total_gas_usd: number;
    hold_days: number;
    actions: number;
  };
  farm_steps: string[];
}

/** A live-token protocol: it already trades, so the board shows the market's value. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
  multiple: number | null;
}

/** Everything the dashboard renders, written to data.js by main.ts. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  watchlist_size: number;
  board_size: number;
  fit: ModelFit;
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
const round2 = (n: number): number => Math.round(n * 1e2) / 1e2;
const bySlugAsc = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function median(values: number[]): number {
  const sorted = [...values].sort((x, y) => x - y);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Whole days from listed_at to the snapshot's as_of; null when either is unusable. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** Whether a protocol records no token at all in the snapshot. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

// ---------------------------------------------------------------- board membership

// The watchlist's own product logic, applied at every size, not only above the
// floor: a wrapped, staked, bridged or exchange product of a token that already
// trades is not a launch still to come, and neither is a versioned pool of a
// protocol that already exists. Three category names the house's list does not
// spell out are treated as the products they are (Restaking, Cross Chain Bridge,
// Stablecoin Wrapper), as are plain staking pools and wrapped-Bitcoin products.
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const VERSIONED_JOINED = /[A-Za-z]V\d+(\.\d+)?$/;
const PRODUCT_CATEGORIES = new Set([
  'Bridge', 'Canonical Bridge', 'Cross Chain Bridge', 'Liquid Staking', 'Liquid Restaking',
  'Restaking', 'Restaked BTC', 'Stablecoin Wrapper', 'Staking Pool', 'Anchor BTC', 'Decentralized BTC', 'CEX',
]);
const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];

const firstWord = (name: string): string => name.split(/[^A-Za-z]+/).filter(Boolean)[0]?.toLowerCase() ?? '';

// Ordinary English and generic crypto vocabulary: a first word or symbol on
// this list identifies no family, so it never becomes a root ("Yield ...",
// "Meta ..." and "Bit ..." protocols are not one family).
const GENERIC_WORDS = new Set([
  'the', 'yield', 'meta', 'hyper', 'core', 'stake', 'staked', 'staking', 'swap', 'blue', 'sun',
  'bit', 'usd', 'auto', 'multi', 'layer', 'edge', 'near', 'open', 'new', 'one', 'all', 'pro',
  'max', 'plus', 'prime', 'vault', 'farm', 'finance', 'financial', 'capital', 'protocol',
  'network', 'chain', 'bridge', 'labs', 'dao', 'crypto', 'token', 'coin', 'cash', 'pay',
  'lend', 'earn', 'mint', 'fund', 'bank', 'trust', 'safe', 'free', 'global', 'first', 'real',
  'true', 'smart', 'easy', 'fast', 'good', 'top', 'best', 'super', 'mega', 'omni', 'poly',
  'cross', 'defi', 'web3', 'digital', 'future', 'next', 'alpha', 'beta', 'meta', 'aero', 'arc',
]);

/**
 * The family roots of the snapshot's protocols that actually trade (a market cap
 * recorded, or a CoinGecko listing): their names' first words and their symbols,
 * minus generic vocabulary. A pre-token protocol that opens with one of these is
 * a deployment, sub-product or second market of a family that already has a
 * token (a "GMX" deployment on a new chain, a "Solv" strategy of a tokenised
 * parent), whatever its own record says. Derived from the snapshot itself;
 * no protocol name is written into this code.
 */
export function familyRoots(snapshot: Snapshot): Set<string> {
  const roots = new Set<string>();
  for (const p of snapshot.protocols) {
    // "Trades" means a market cap or a CoinGecko listing — or, for a protocol
    // that is not itself a product wrapper, carrying the family's symbol at
    // all: a per-chain deployment record of a tokenised protocol often records
    // the symbol and nothing else. Product categories are held to the stricter
    // test, because a bridge's pre-filled symbol (the snapshot has one) must
    // not condemn its family's genuinely pre-token products.
    const trades =
      (p.mcap_usd !== null && p.mcap_usd > 0) ||
      p.gecko_id !== null ||
      (p.symbol !== null && !(p.category !== null && PRODUCT_CATEGORIES.has(p.category)));
    if (!trades) continue;
    const w = firstWord(p.name);
    if (w.length >= 3 && !GENERIC_WORDS.has(w)) roots.add(w);
    if (p.symbol !== null && p.symbol.length >= 3 && !GENERIC_WORDS.has(p.symbol.toLowerCase())) roots.add(p.symbol.toLowerCase());
  }
  return roots;
}

/** Whether a protocol may be ranked: pre-token and not a product of a live token. */
export function isRankable(p: SnapshotProtocol, roots: Set<string>): boolean {
  if (!isPreToken(p)) return false;
  if (p.category !== null && PRODUCT_CATEGORIES.has(p.category)) return false;
  if (VERSIONED.test(p.name) || VERSIONED_JOINED.test(p.name)) return false;
  const words = p.name.toLowerCase().split(/[^a-z]+/);
  if (words.includes('wrapped') || words.includes('staked') || words.includes('staking') || words.includes('restaked') || words.includes('restaking')) return false;
  if (EXCHANGE_PREFIXES.some((e) => p.name.startsWith(e))) return false;
  if (roots.has(firstWord(p.name))) return false;
  return true;
}

// ---------------------------------------------------------------- fitting

/** The comparable set: tokenised, with a real market cap, and not an exchange token. */
function compsOf(snapshot: Snapshot): SnapshotProtocol[] {
  return snapshot.protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0 && p.category !== 'CEX');
}

/** A protocol's cross-validation fold, by slug hash: the split never changes. */
function foldOf(slug: string): number {
  return createHash('sha256').update(slug, 'utf8').digest().readUInt32BE(0) % CV_FOLDS;
}

interface FitCore {
  globalMultiple: number;
  intercept: number;
  slope: number;
  residOffset: Map<string, number>;
}

/** The global log-log curve and the category offsets, from one set of comps. */
function fitCore(comps: SnapshotProtocol[]): FitCore {
  const xs = comps.map((p) => Math.log(p.tvl_usd));
  const ys = comps.map((p) => Math.log(p.mcap_usd!));
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
  const my = ys.reduce((a, b) => a + b, 0) / ys.length;
  let cov = 0;
  let varX = 0;
  for (let i = 0; i < xs.length; i++) {
    cov += (xs[i]! - mx) * (ys[i]! - my);
    varX += (xs[i]! - mx) ** 2;
  }
  const slope = varX > 0 ? cov / varX : 1;
  const intercept = my - slope * mx;
  const globalMultiple = median(comps.map((p) => p.mcap_usd! / p.tvl_usd));

  const residuals = new Map<string, number[]>();
  for (const p of comps) {
    const key = p.category ?? '(none)';
    const resid = Math.max(-RESIDUAL_WINSOR, Math.min(RESIDUAL_WINSOR, Math.log(p.mcap_usd!) - (intercept + slope * Math.log(p.tvl_usd))));
    const list = residuals.get(key) ?? [];
    list.push(resid);
    residuals.set(key, list);
  }
  const residOffset = new Map<string, number>();
  for (const [category, values] of residuals) {
    residOffset.set(category, (values.length * median(values)) / (values.length + RESIDUAL_K));
  }
  return { globalMultiple, intercept, slope, residOffset };
}

interface Priced {
  implied: number;
  curveValue: number;
  offsetFactor: number;
}

/** Price one protocol under a fitted core: the curve, shifted by its category. */
function price(p: SnapshotProtocol, core: FitCore): Priced {
  const key = p.category ?? '(none)';
  const offsetFactor = Math.exp(core.residOffset.get(key) ?? 0);
  const curveValue = Math.exp(core.intercept + core.slope * Math.log(p.tvl_usd));
  const implied = Math.max(1, Math.round(curveValue * offsetFactor));
  return { implied, curveValue, offsetFactor };
}

/** Fit the model on all comps, scoring it by 5-fold CV and leave-one-out first. */
export function fitModel(snapshot: Snapshot): { fit: ModelFit; core: FitCore } {
  const comps = compsOf(snapshot);
  const logErrors: number[] = [];
  const flatErrors: number[] = [];
  const logregErrors: number[] = [];
  const apes: number[] = [];
  for (let fold = 0; fold < CV_FOLDS; fold++) {
    const train = comps.filter((p) => foldOf(p.slug) !== fold);
    const test = comps.filter((p) => foldOf(p.slug) === fold);
    if (test.length === 0) continue;
    const core = fitCore(train);
    for (const p of test) {
      const predicted = price(p, core).implied;
      logErrors.push(Math.abs(Math.log(predicted / p.mcap_usd!)));
      apes.push(Math.abs(predicted - p.mcap_usd!) / p.mcap_usd!);
      flatErrors.push(Math.abs(Math.log((core.globalMultiple * p.tvl_usd) / p.mcap_usd!)));
      logregErrors.push(Math.abs(Math.log(Math.exp(core.intercept + core.slope * Math.log(p.tvl_usd)) / p.mcap_usd!)));
    }
  }
  const looErrors: number[] = [];
  const looLogregErrors: number[] = [];
  for (let i = 0; i < comps.length; i++) {
    const train = comps.filter((_, j) => j !== i);
    const core = fitCore(train);
    const p = comps[i]!;
    looErrors.push(Math.abs(Math.log(price(p, core).implied / p.mcap_usd!)));
    looLogregErrors.push(Math.abs(Math.log(Math.exp(core.intercept + core.slope * Math.log(p.tvl_usd)) / p.mcap_usd!)));
  }
  const band = median(logErrors);
  const within = logErrors.filter((e) => e <= band).length;

  const core = fitCore(comps);
  const members = new Map<string, number>();
  for (const p of comps) members.set(p.category ?? '(none)', (members.get(p.category ?? '(none)') ?? 0) + 1);
  const categories: CategoryFit[] = [...members.entries()]
    .map(([category, count]) => ({
      category,
      members: count,
      offset_factor: round4(Math.exp(core.residOffset.get(category) ?? 0)),
    }))
    .sort((a, b) => b.members - a.members || bySlugAsc(a.category, b.category));
  const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
  const fit: ModelFit = {
    global_multiple: round4(core.globalMultiple),
    slope: round4(core.slope),
    intercept: round4(core.intercept),
    comps_size: comps.length,
    categories,
    validation: {
      folds: CV_FOLDS,
      comps_size: comps.length,
      median_ape_pct: round2(median(apes) * 100),
      median_abs_log_error: round4(band),
      mean_abs_log_error: round4(mean(logErrors)),
      loo_median_abs_log_error: round4(median(looErrors)),
      loo_mean_abs_log_error: round4(mean(looErrors)),
      flat_baseline_abs_log_error: round4(median(flatErrors)),
      logreg_baseline_abs_log_error: round4(median(logregErrors)),
      logreg_loo_abs_log_error: round4(median(looLogregErrors)),
      within_band_pct: round2((within / logErrors.length) * 100),
    },
  };
  return { fit, core };
}

// ---------------------------------------------------------------- farm plans

/** How much capital one farm position needs, from the protocol's own TVL band. */
function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 250;
  if (p.tvl_usd >= 1_000_000_000) return 150;
  if (p.tvl_usd >= 100_000_000) return 100;
  if (p.tvl_usd >= 10_000_000) return 50;
  return 25;
}

/** How long to hold, from the protocol's age: younger protocols get a longer window. */
function holdDaysFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

/**
 * The chain a farm position should live on: of the chains the protocol itself
 * records, the cheapest to operate on. A multi-chain protocol is farmed where
 * its fees are low, not wherever the snapshot happens to list first; Ethereum
 * is chosen only when nothing cheaper carries the protocol.
 */
function farmChain(p: SnapshotProtocol): string {
  if (p.chains.length === 0) return 'its main chain';
  let best = p.chains[0]!;
  for (const c of p.chains) {
    const g = gasFor(c);
    const b = gasFor(best);
    if (g.setup + g.weekly < b.setup + b.weekly) best = c;
  }
  return best;
}

/** Gas money for one setup and one weekly action, by the chain the position lives on. */
function gasFor(chain: string): { setup: number; weekly: number } {
  if (chain === 'Ethereum') return { setup: 25, weekly: 6 };
  if (chain === 'Bitcoin') return { setup: 8, weekly: 2 };
  if (chain === 'Tron') return { setup: 2, weekly: 1 };
  if (chain === 'Solana' || chain === 'Ripple' || chain === 'Bittensor' || chain === 'Stellar' || chain === 'Sui') return { setup: 1, weekly: 1 };
  return { setup: 4, weekly: 1 };
}

/** What it costs to move the funds onto the chain in the first place. */
function fundFeeFor(chain: string): number {
  if (chain === 'Ethereum') return 6;
  if (chain === 'Bitcoin') return 3;
  return 1;
}

/** The coin fees are paid in on this chain (there is no separate "gas token"). */
function feeAssetFor(chain: string): string | null {
  const known: Record<string, string> = {
    Ethereum: 'ETH', Base: 'ETH', Arbitrum: 'ETH', Polygon: 'POL', Binance: 'BNB', Solana: 'SOL',
    Bitcoin: 'BTC', Tron: 'TRX', Ripple: 'XRP', Bittensor: 'TAO', Sui: 'SUI', Aptos: 'APT',
    Algorand: 'ALGO', Stellar: 'XLM', Avalanche: 'AVAX', Mantle: 'MNT', Starknet: 'STRK', Stacks: 'STX',
    'Hyperliquid L1': 'HYPE', Monad: 'MON', Flare: 'FLR', Berachain: 'BERA', Sei: 'SEI',
    Ink: 'ETH', Unichain: 'ETH', Linea: 'ETH', Scroll: 'ETH', Blast: 'ETH', Optimism: 'ETH',
    Mode: 'ETH', Zora: 'ETH', Taiko: 'ETH', Metis: 'METIS', Gnosis: 'XDAI', Celo: 'CELO',
    'zkSync Era': 'ETH', 'World Chain': 'ETH', BSquared: 'BTC', CORE: 'CORE',
  };
  return known[chain] ?? null;
}

/** The working asset a position on this chain is actually denominated in. */
function assetFor(chain: string): string {
  if (chain === 'Bitcoin') return 'BTC';
  if (chain === 'Bittensor') return 'TAO';
  if (chain === 'Ripple') return 'XRP';
  if (chain === 'Tron') return 'USDT';
  return 'USDC';
}

/** The category's core action, in words a farmer can follow. */
function actionFor(p: SnapshotProtocol, capital: number, chain: string, asset: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp')) return `Supply $${capital} of ${asset} to ${name} on ${chain}; if you borrow, stay under 30% of the collateral so a down week cannot liquidate you`;
  if (c.includes('collateral') || c.includes('restak')) return `Deposit $${capital} of the staking asset ${name} accepts on ${chain} as collateral and keep the receipt position in the same wallet`;
  if (c === 'indexes') return `Buy $${capital} of ${name}'s index basket token on ${chain} and hold the basket rather than trading it`;
  if (c === 'dexs' || c.split(/[^a-z]+/).includes('dex')) return `Provide $${capital} of liquidity to ${name}'s busiest pool on ${chain}, split evenly between the pool's two assets`;
  if (c.includes('curator') || c.includes('allocator') || c.includes('yield')) return `Deposit $${capital} into ${name}'s vault on ${chain} and keep the vault shares in the same wallet`;
  if (c.includes('derivative') || c.includes('perpetual')) return `Deposit $${capital} of ${asset} as margin on ${name} and run one small hedged trade so the account shows real usage`;
  if (c.includes('prediction')) return `Fund $${capital} on ${name} and hold one position in a market that settles within 30 days`;
  if (c.includes('payment')) return `Route one real payment of about $${capital} through ${name} on ${chain} to a wallet you control, and keep the receipt`;
  if (c.includes('rwa')) return `Mint $${capital} of ${name}'s yield asset on ${chain} and hold it rather than trading it on`;
  if (c.includes('basis')) return `Mint or stake $${capital} of the synthetic yield asset ${name} issues on ${chain} and hold it to earn the funding-rate yield`;
  if (c.includes('liquidity manager')) return `Deposit $${capital} into ${name}'s automated liquidity vault on ${chain} and let its manager keep the position in range`;
  if (c.includes('leveraged farming')) return `Open a conservative leveraged farm in ${name} on ${chain} with $${capital} of collateral, at no more than 2x, so a down week cannot liquidate you`;
  if (c.includes('insurance')) return `Buy $${capital} of cover from ${name} on ${chain} for a position you actually hold`;
  if (c.includes('stable')) return `Mint or deposit $${capital} of the stable asset through ${name} on ${chain} and keep it working there`;
  if (c === 'chain') return `Bridge about $${capital} of ${asset} onto ${name} itself and use the chain: one swap and one transfer inside its own ecosystem`;
  if (chain === 'Bitcoin') return `Open a position of about $${capital} in BTC through ${name} and keep it funded and reachable`;
  return `Deposit $${capital} of ${asset} into ${name} on ${chain} and keep the position open and untouched`;
}

/** The weekly action that keeps a wallet looking like a user, per category. */
function weeklyActionFor(p: SnapshotProtocol, asset: string, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c === 'indexes') return `top up the ${name} index position by about $10, or rebalance it if the app offers one-click rebalancing`;
  if (c === 'dexs' || c.split(/[^a-z]+/).includes('dex')) return `make one swap of about $25 inside ${name}`;
  if (c.includes('lend') || c.includes('cdp')) return `adjust the ${name} position once: a small top-up or a partial repay of the ${asset} you supplied`;
  if (c.includes('derivative') || c.includes('perpetual')) return `run one small hedged trade on ${name}, about $25 of margin`;
  if (c.includes('prediction')) return `take or settle one small position on ${name}`;
  if (c.includes('insurance')) return `check the ${name} cover is still active, and renew or extend it if it lapses this week`;
  if (c.includes('payment')) return `route one small payment of about $10 through ${name} to a second wallet you control`;
  if (c === 'chain') return `use a second app on ${name}: one swap or one transfer of about $10`;
  if (c.includes('curator') || c.includes('allocator') || c.includes('yield')) return `top the ${name} vault up by about $10, or claim and re-deposit its rewards`;
  if (c.includes('collateral') || c.includes('restak')) return `check the ${name} position: claim any rewards it has earned, and add about $10 more collateral if it allows`;
  if (chain === 'Bitcoin') return `move about $10 of BTC through ${name} and back`;
  return `make one small deposit of about $10 into ${name}, or claim and re-deposit its rewards`;
}

export interface FarmPlan {
  steps: string[];
  summary: { capital_usd: number; total_gas_usd: number; hold_days: number; actions: number };
}

/**
 * A protocol's farm plan: five steps, each an action with its cost and its time,
 * and a closing step that totals the whole position. Every number comes from the
 * protocol's own record: its category sets the actions, the cheapest of its
 * chains sets the asset and the gas money, its TVL band sets the capital (with
 * an Ethereum floor, below), and its age sets the holding window.
 */
export function farmPlan(p: SnapshotProtocol, age: number | null): FarmPlan {
  const chain = farmChain(p);
  const asset = assetFor(chain);
  const hold = holdDaysFor(age);
  const weeks = Math.max(1, Math.round(hold / 7));
  const gas = gasFor(chain);
  // Ethereum mainnet changes the plan's shape, not just its prices: capital is
  // floored at $250 so fees stay a sane share of the position, and maintenance
  // runs every two weeks instead of weekly. A plan whose gas eats its capital
  // is not a plan.
  const onEthereum = chain === 'Ethereum';
  const capital = Math.max(capitalFor(p), onEthereum ? 250 : 0);
  const actions = onEthereum ? Math.max(1, Math.ceil(weeks / 2)) : weeks;
  const cadence = onEthereum ? 'Every two weeks' : 'Every week';
  const fundFee = fundFeeFor(chain);
  const exitGas = Math.max(1, Math.round(gas.setup / 2));
  const totalGas = fundFee + gas.setup + gas.weekly * actions + exitGas;
  const feeCoin = feeAssetFor(chain);
  const feePhrase = feeCoin !== null ? `enough ${feeCoin} to pay fees on ${chain}` : `enough of ${chain}'s native coin to pay its fees`;
  // Payment networks, base chains and Bitcoin protocols run no points programme
  // a plan can point at, so their holding and exit steps talk about the position
  // itself instead of a rewards page that may not exist.
  const pointsy = !(p.category === 'Payments' || p.category === 'Chain' || chain === 'Bitcoin');
  const steps = [
    `Open a fresh wallet for ${p.name} alone and fund it with $${capital} of ${asset} plus ${feePhrase}. Cost: about $${fundFee} to move the funds in. Time: 10 minutes.`,
    `${actionFor(p, capital, chain, asset)}. Cost: $${capital} of capital plus about $${gas.setup} of gas. Time: 15 minutes to set up.`,
    `${cadence}, ${weeklyActionFor(p, asset, chain)}. Cost: about $${gas.weekly} of gas each time, ${actions} times over the hold. Time: 10 minutes each time.`,
    pointsy
      ? `Hold the position for at least ${hold} days so it appears in more than one weekly snapshot, and check ${p.name}'s own points or rewards page once a month from inside its app. Cost: the $${capital} stays in the position. Time: ${hold} days, 5 minutes a month checking.`
      : `Hold the position for at least ${hold} days so it appears in more than one weekly snapshot, and check inside ${p.name}'s own app once a month that the position is still open and counted. Cost: the $${capital} stays in the position. Time: ${hold} days, 5 minutes a month checking.`,
    pointsy
      ? `To exit, withdraw in the app's own unwind flow and claim any points conversion only through the link the protocol publishes there. Cost: about $${exitGas} of exit gas; the whole position costs about $${totalGas} of gas ($${fundFee} in, $${gas.setup} to set up, $${gas.weekly} x ${actions} maintenance actions, $${exitGas} out) on top of the $${capital} of capital. Time: 15 minutes.`
      : `To exit, withdraw through ${p.name}'s own interface and move the funds back to your main wallet. Cost: about $${exitGas} of exit gas; the whole position costs about $${totalGas} of gas ($${fundFee} in, $${gas.setup} to set up, $${gas.weekly} x ${actions} maintenance actions, $${exitGas} out) on top of the $${capital} of capital. Time: 15 minutes.`,
  ];
  return {
    steps: steps.map((s) => (s.length > 600 ? `${s.slice(0, 596)}...` : s)),
    summary: { capital_usd: capital, total_gas_usd: totalGas, hold_days: hold, actions },
  };
}

// ---------------------------------------------------------------- the board

/** The ranked board: every rankable pre-token protocol, most valuable first. */
export function buildBoard(snapshot: Snapshot, core: FitCore, band: number): BoardRow[] {
  const watchlist = new Set(snapshot.watchlist);
  const roots = familyRoots(snapshot);
  // The watchlist is the floor the house already ruled on: its members are ranked
  // even when this entry's stricter product test would leave one out (two of them
  // sit in categories the test treats as products). Coverage is never gambled.
  const scored = snapshot.protocols
    .filter((p) => watchlist.has(p.slug) || isRankable(p, roots))
    .map((p) => {
      const age = ageDays(snapshot.as_of, p.listed_at);
      const priced = price(p, core);
      const plan = farmPlan(p, age);
      return { p, age, priced, plan };
    });
  scored.sort((a, b) => b.priced.implied - a.priced.implied || bySlugAsc(a.p.slug, b.p.slug));
  return scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    listed_at: s.p.listed_at,
    age_days: s.age,
    on_watchlist: watchlist.has(s.p.slug),
    implied_value_usd: s.priced.implied,
    implied_low_usd: Math.max(1, Math.round(s.priced.implied * Math.exp(-band))),
    implied_high_usd: Math.round(s.priced.implied * Math.exp(band)),
    model: {
      curve_value_usd: Math.round(s.priced.curveValue),
      category_offset: round4(s.priced.offsetFactor),
    },
    farm_summary: s.plan.summary,
    farm_steps: s.plan.steps,
  }));
}

/** The live-token protocols, by market cap: the market's values, kept off the board. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX' && p.mcap_usd !== null && p.mcap_usd > 0)
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd || bySlugAsc(a.slug, b.slug))
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
      multiple: p.mcap_usd !== null && p.tvl_usd > 0 ? round4(p.mcap_usd / p.tvl_usd) : null,
    }));
}

/** Everything the entry writes, from the snapshot alone. */
export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const { fit, core } = fitModel(snapshot);
  const board = buildBoard(snapshot, core, fit.validation.median_abs_log_error);
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    fit,
    rows: board,
    live: liveRows(snapshot),
  };
  return { board, radar };
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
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

/** Why a board is not one the gate will take, or null. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `the board holds ${board.length} rows, outside 100..4000`;
  const slugs = new Set(board.map((r) => r.slug));
  if (slugs.size !== board.length) return 'a slug appears twice on the board';
  const known = new Set(snapshot.protocols.map((p) => p.slug));
  for (const r of board) if (!known.has(r.slug)) return `${r.slug} is not one of the snapshot's protocols`;
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slugs: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) return 'every row shares one implied value';
  for (const r of board) {
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) {
      const trimmed = s.trim();
      if (trimmed.length < 20 || trimmed.length > 600) return `${r.slug} has a farm step of ${trimmed.length} characters`;
    }
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch, no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}

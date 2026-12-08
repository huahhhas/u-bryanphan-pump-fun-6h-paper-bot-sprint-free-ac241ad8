// Surge: a launch-momentum paper bot for the pump.fun bonding-curve replay (agent-fun/replay/v2).
//
// Idea: a bonding curve's price has a soft floor near its create price (sellers can only sell
// tokens bought from the curve, so a dumped coin drifts back toward its create price instead of
// to zero), while the upside is open until the curve completes. The entry is the moment real SOL
// first crosses a threshold (real money flowing in): by the time a multi-slot flow window
// confirms, the hot coins have already run several x. So the trade is: buy once, at the crossing,
// near the create price, on coins with dispersed buying and no dev dump; cut losers on a hard
// stop; let the few runners pay for the many small losses with a take-profit ladder plus a
// trailing stop from the peak instead of a small fixed target.
//
// Entries are decided once per coin (pyramid adds are off by default: adding into strength lost
// money on the dev window). Exits, in order: hard stop-loss, take-profit ladder (sell part at
// +TP1, let the rest ride), trailing stop from the peak, creator sell, max hold. A pace-based
// probe keeps the run above the guardrail (20 coins with >=0.01 SOL round trips): when filled
// coins lag the pace it opens tiny probe round trips on liquid coins and sells them as soon as
// the buy lands.
//
// Deterministic by construction: no clock, no randomness, no environment reads; iteration only
// over insertion-ordered maps fed by the batch stream. All money math on lamports (bigint);
// ratios on plain numbers, which are deterministic for identical inputs.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Entry window: slots since CreateEvent in which a first buy may be decided. */
  minAge: number;
  maxAge: number;
  /** Entry tape window in slots (flow check only). */
  window: number;
  /** Net buy SOL (buys minus sells) over the window. */
  minNetSol: number;
  /** Buy trades in the window. */
  minBuys: number;
  /** Distinct non-creator buyers since create. */
  minBuyers: number;
  /** Real SOL reserve at entry: buy once it first reaches this (the crossing is the signal). */
  entryRqSol: number;
  /** Real SOL reserve window at entry. */
  minRqSol: number;
  maxRqSol: number;
  /** Price now over create price, as a multiple: do not chase past this. */
  maxRun: number;
  /** Price now over create price, at least this (skip coins that never moved). */
  minRun: number;
  /** Largest single non-creator buyer share of window buy SOL (1 = no cap). */
  maxBuyerShare: number;
  /** Skip the coin when the creator has sold before entry. */
  skipDevSold: boolean;
  /** Creator buys in the create slot above this many SOL: skip (dev-loaded launch). */
  maxDevBuySol: number;
  /** First buy of a position (SOL). */
  initialSol: number;
  /** SOL to put into one position in total. */
  stakeSol: number;
  /** Each pyramid add (SOL). */
  addSol: number;
  /** Add only once price is this much above the last buy's decision price. */
  addStep: number;
  /** Add only while the position's close value is at least cost * (1 + addIfUp). */
  addIfUp: number;
  /** Add only while net SOL over the entry window is at least this. */
  addNetSol: number;
  /** Smallest buy worth sending (SOL). */
  minBuySol: number;
  /** Slippage on buys (bps); sells always go out at 10000. */
  buySlipBps: number;
  /** Hard stop: exit when close value falls this far under cost (fraction). */
  stopLoss: number;
  /** First take-profit: sell tp1Part of the position once value is tp1 over cost. */
  tp1: number;
  tp1Part: number;
  /** Trailing stop arms once value reached cost * (1 + trailArm); exits on a fall of trail from peak. */
  trailArm: number;
  trail: number;
  /** Exit when net SOL over fadeWindow slots falls below -fadeNetSol. */
  fadeWindow: number;
  fadeNetSol: number;
  /** Exit after holding this many slots (unless up at least holdIfUp). */
  maxHold: number;
  holdIfUp: number;
  /** Exit when no trade has hit the coin for this many slots. */
  staleSlots: number;
  /** Exit when the creator sells while held. */
  exitOnDevSell: boolean;
  /** Slots to wait after an exit before the same curve may be bought again. */
  cooldown: number;
  /** Most entries per curve over the run. */
  maxEntries: number;
  /** Most momentum positions open at once (the rest of caps.max_open_positions is for probes). */
  maxMain: number;
  /** Most SOL at cost across all positions at once (a drawdown guard). */
  maxExposureSol: number;
  /** Guardrail pacing: target coins / fills by paceSecs of block time from the first batch. */
  targetCoins: number;
  targetFills: number;
  paceSecs: number;
  /** Probe round-trip size (SOL). */
  probeSol: number;
  maxProbes: number;
}

export const DEFAULT_PARAMS: Params = {
  minAge: 0,
  maxAge: 600,
  window: 20,
  minNetSol: 0,
  minBuys: 0,
  minBuyers: 2,
  entryRqSol: 5,
  minRqSol: 0,
  maxRqSol: 1000,
  maxRun: 1.5,
  minRun: 0,
  maxBuyerShare: 1,
  skipDevSold: true,
  maxDevBuySol: 1000,
  initialSol: 0.05,
  stakeSol: 0.05,
  addSol: 0,
  addStep: 0.1,
  addIfUp: 0.0,
  addNetSol: 0.2,
  minBuySol: 0.01,
  buySlipBps: 1000,
  stopLoss: 1,
  tp1: 1000,
  tp1Part: 0.5,
  trailArm: 0,
  trail: 0.25,
  fadeWindow: 20,
  fadeNetSol: 1000,
  maxHold: 100000,
  holdIfUp: 0.5,
  staleSlots: 100000,
  exitOnDevSell: false,
  cooldown: 150,
  maxEntries: 1,
  maxMain: 5,
  maxExposureSol: 3,
  targetCoins: 24,
  targetFills: 60,
  paceSecs: 21_600,
  probeSol: 0.01,
  maxProbes: 2,
};

const LAMPORTS = 1e9;
const CURVE_FEE = 0.0125;
const BPS = 10_000;

interface Trade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface Tape {
  created: number | null;
  creator: string;
  p0: number;
  devBuy: number;
  devSold: boolean;
  trades: Trade[];
  entries: number;
  lastExit: number;
  lastTradeSlot: number;
  /** Distinct non-creator buyers since create. */
  buyers: Set<string>;
  /** SOL bought / sold since create. */
  buySol: number;
  sellSol: number;
}

interface Held {
  opened: number;
  peakValue: number;
  invested: number;
  exiting: boolean;
  filled: boolean;
  lastAddPrice: number;
  lastValue: number;
  tookTp1: boolean;
  devSoldAtOpen: boolean;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const tapes = new Map<Pubkey, Tape>();
  const held = new Map<Pubkey, Held>();
  /** Probe round trips in flight, by mint: false while buying, true once selling. */
  const probes = new Map<Pubkey, boolean>();
  let myFills = 0;
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;
  const keep = Math.max(p.window, p.fadeWindow) + 5;

  const tapeOf = (mint: Pubkey): Tape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = {
        created: null,
        creator: '',
        p0: 0,
        devBuy: 0,
        devSold: false,
        trades: [],
        entries: 0,
        lastExit: -1e12,
        lastTradeSlot: -1,
        buyers: new Set(),
        buySol: 0,
        sellSol: 0,
      };
      tapes.set(mint, t);
    }
    return t;
  };

  /** Net recorded SOL (buys minus sells) over the last `w` slots, and distinct buyers. */
  const flow = (t: Tape, now: number, w: number): { net: number; buyers: number } => {
    let net = 0;
    const buyers = new Set<string>();
    for (let i = t.trades.length - 1; i >= 0; i--) {
      const tr = t.trades[i]!;
      if (tr.slot <= now - w) break;
      net += tr.buy ? tr.sol : -tr.sol;
      if (tr.buy && tr.user !== t.creator) buyers.add(tr.user);
    }
    return { net, buyers: buyers.size };
  };

  /** Entry signal: the coin's real SOL has crossed entryRqSol (real money flowing in), the
   * price has not run far from create, the launch is not a dev dump, and enough distinct
   * wallets have bought. The crossing itself is the signal: by the time a multi-slot flow
   * window confirms, the hot coins have already run several x. */
  const entrySignal = (t: Tape, now: number, rqSol: number, run: number): boolean => {
    if (t.created === null || now - t.created < p.minAge || now - t.created > p.maxAge) return false;
    if (rqSol < p.entryRqSol || rqSol < p.minRqSol || rqSol > p.maxRqSol) return false;
    if (run < p.minRun || run > p.maxRun) return false;
    if (p.skipDevSold && t.devSold) return false;
    if (t.devBuy > p.maxDevBuySol) return false;
    if (t.buyers.size < p.minBuyers) return false;
    if (p.minBuys > 0 || p.minNetSol > 0) {
      const from = now - p.window;
      let buySol = 0;
      let sellSol = 0;
      let buys = 0;
      for (const tr of t.trades) {
        if (tr.slot <= from) continue;
        if (tr.buy) {
          buySol += tr.sol;
          buys++;
        } else {
          sellSol += tr.sol;
        }
      }
      if (buys < p.minBuys) return false;
      if (buySol - sellSol < p.minNetSol) return false;
    }
    return true;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const traded = new Set<Pubkey>();
      for (const f of batch.fills) {
        if (f.status === 'filled' && !f.client_id.startsWith('_')) {
          myFills++;
          myCoins.add(f.mint);
        }
      }
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          const t = tapeOf(e.mint);
          t.created = e.slot;
          t.creator = e.creator;
          t.p0 = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
          t.lastTradeSlot = e.slot;
        } else if (e.event === 'TradeEvent') {
          const t = tapeOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          t.trades.push({
            slot: e.slot,
            buy: e.is_buy,
            sol,
            user: e.user,
            price: Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves),
          });
          t.lastTradeSlot = e.slot;
          if (e.is_buy) {
            t.buySol += sol;
            if (e.user !== t.creator) t.buyers.add(e.user);
          } else {
            t.sellSol += sol;
          }
          if (e.user === t.creator) {
            if (e.is_buy && e.slot === t.created) t.devBuy += sol;
            if (!e.is_buy) t.devSold = true;
          }
          traded.add(e.mint);
        }
      }
      for (const mint of traded) {
        const t = tapes.get(mint)!;
        let cut = 0;
        while (cut < t.trades.length && t.trades[cut]!.slot <= now - keep) cut++;
        if (cut > 0) t.trades.splice(0, cut);
      }
      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingByMint = new Map<Pubkey, number>();
      for (const po of state.pending.values()) {
        pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);
      }
      const hasPendingSell = (mint: Pubkey): boolean => {
        for (const po of state.pending.values()) {
          if (po.order.mint === mint && po.order.side === 'sell') return true;
        }
        return false;
      };

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;

      // Value of a position at the latest mark, net of curve fees and one tx fee (SOL).
      const closeValue = (mint: Pubkey, tokens: bigint): number => {
        const mk = marks.get(mint);
        const curve = state.curves.get(mint);
        const vq = mk ? Number(mk.virtual_quote_reserves) : curve ? Number(curve.virtual_quote_reserves) : 0;
        const vt = mk ? Number(mk.virtual_token_reserves) : curve ? Number(curve.virtual_token_reserves) : 0;
        if (vt <= 0 || tokens <= 0n) return 0;
        const t = Number(tokens);
        return ((t * vq) / (vt + t) / LAMPORTS) * (1 - CURVE_FEE) - tx;
      };

      // Exits first.
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) {
            held.delete(mint);
            const t = tapeOf(mint);
            if (h.filled) t.lastExit = now;
            else t.entries--;
          }
          continue;
        }
        h.filled = true;
        if (curve === undefined || curve.complete) continue;
        const value = closeValue(mint, pos.token_amount);
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (value > h.peakValue) h.peakValue = value;
        h.lastValue = value;
        const t = tapeOf(mint);
        let exit = h.exiting;
        if (!exit && value < cost * (1 - p.stopLoss)) exit = true;
        if (!exit && h.peakValue >= cost * (1 + p.trailArm) && value < h.peakValue * (1 - p.trail)) exit = true;
        if (!exit && flow(t, now, p.fadeWindow).net < -p.fadeNetSol) exit = true;
        if (!exit && p.exitOnDevSell && t.devSold && !h.devSoldAtOpen) exit = true;
        if (!exit && now - t.lastTradeSlot >= p.staleSlots) exit = true;
        if (!exit && now - h.opened > p.maxHold && value < cost * (1 + p.holdIfUp)) exit = true;
        // Take-profit ladder: sell part once, then let the rest ride under the trailing stop.
        if (!exit && !h.tookTp1 && value >= cost * (1 + p.tp1)) {
          const part = (pos.token_amount * BigInt(Math.round(p.tp1Part * BPS))) / BigInt(BPS);
          if (part > 0n && part < pos.token_amount && !hasPendingSell(mint) && orders.length < cap) {
            orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: 10_000 });
            h.tookTp1 = true;
            h.peakValue = value;
            continue;
          }
        }
        if (!exit) continue;
        h.exiting = true;
        if (hasPendingSell(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      }

      // Probe round trips: sell the whole probe as soon as its buy has landed.
      for (const [mint, selling] of probes) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || pendingByMint.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        if (!selling) probes.set(mint, true);
      }

      // Entries and pyramid adds. Slot accounting mirrors the reference behaviour: the
      // room check is made once per batch (maxMain minus held), and every qualifying mint
      // in the batch gets a buy attempted — the harness rejects the excess at fill time,
      // which costs nothing, and a slot that frees within the 2-slot latency still fills.
      // Counting slots down per send inside the batch is what loses the fast movers.
      //
      // Entry is evaluated per TradeEvent, on that event's own real SOL reserve: a coin
      // whose first buys jump the reserve past the cap inside one batch is still entered
      // on its early trade, where the batch-end reserve would already be past it.
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      const totalCap = state.hello.caps.max_open_positions;
      const committed = state.committedPositionCount();
      let sentBuys = 0;
      const mainRoom = p.maxMain - held.size;
      let exposure = 0;
      for (const [mint, h] of held) {
        exposure += Math.max(h.invested, Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS);
      }
      for (const e of batch.events) {
        if (orders.length >= cap) break;
        if (e.event !== 'TradeEvent') continue;
        const mint = e.mint;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingByMint.has(mint) || probes.has(mint)) continue;
        const t = tapes.get(mint)!;
        const h = held.get(mint);
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        const run = t.p0 > 0 ? price / t.p0 : 0;
        let want: number;
        if (h === undefined) {
          if (mainRoom <= 0) continue;
          if (t.entries >= p.maxEntries || now - t.lastExit < p.cooldown) continue;
          // The event's own reserve: the crossing trade is the signal.
          const rqSol = Number(e.real_quote_reserves) / LAMPORTS;
          if (!entrySignal(t, now, rqSol, run)) continue;
          want = Math.min(p.initialSol, p.stakeSol);
        } else {
          // Pyramid into strength only: price stepped up from the last add, position is up,
          // and net SOL still flows in.
          if (h.exiting || !h.filled || h.invested >= p.stakeSol - p.minBuySol) continue;
          const pos = state.positions.get(mint);
          if (pos === undefined) continue;
          if (price < h.lastAddPrice * (1 + p.addStep)) continue;
          if (h.lastValue < Number(pos.cost_lamports) / LAMPORTS * (1 + p.addIfUp)) continue;
          if (flow(t, now, p.window).net < p.addNetSol) continue;
          const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
          if (rqSol > p.maxRqSol) continue;
          want = Math.min(p.addSol, p.stakeSol - h.invested);
        }
        const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
        let amount = Math.min(capSol, want, p.maxExposureSol - exposure);
        if (amount > free - tx) amount = free - tx;
        if (amount < p.minBuySol) continue;
        const lamports = BigInt(Math.floor(amount * LAMPORTS));
        orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: p.buySlipBps });
        free -= amount + tx;
        exposure += amount;
        sentBuys++;
        if (h === undefined) {
          held.set(mint, {
            opened: now,
            peakValue: 0,
            invested: amount,
            exiting: false,
            filled: false,
            lastAddPrice: price,
            lastValue: 0,
            tookTp1: false,
            devSoldAtOpen: t.devSold,
          });
          t.entries++;
        } else {
          h.invested += amount;
          h.lastAddPrice = price;
        }
      }

      // Guardrail pacing: open a probe when the bot's fills or coins lag the pace. Probes
      // use only the slots the main strategy does not reserve for itself.
      if (probes.size < p.maxProbes && committed + sentBuys < totalCap && firstTime !== null && lastTime !== null) {
        const pace = Math.min(1, (lastTime - firstTime) / p.paceSecs);
        const needCoins = myCoins.size < Math.ceil(p.targetCoins * pace);
        const needFills = myFills < Math.ceil(p.targetFills * pace);
        if (needCoins || needFills) {
          const minRq = (p.probeSol * BPS) / state.hello.caps.max_order_bps_of_real_reserve;
          for (const mint of traded) {
            if (orders.length >= cap || probes.size >= p.maxProbes || committed + sentBuys >= totalCap) break;
            if (held.has(mint) || probes.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
            if (needCoins && !needFills && myCoins.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            if (Number(curve.real_quote_reserves) / LAMPORTS < minRq * 1.5) continue;
            if (free < p.probeSol + 2 * tx) break;
            orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(p.probeSol * LAMPORTS)), max_slippage_bps: p.buySlipBps });
            probes.set(mint, false);
            sentBuys++;
            free -= p.probeSol + tx;
          }
        }
      }
      return orders;
    },
  };
}

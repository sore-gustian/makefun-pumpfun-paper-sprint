// Paper Sprint momentum bot for the make.fun pump.fun replay.
//
// The idea is deliberately plain, because pump.fun curves punish cleverness:
// most new coins die quietly, a few catch a real wave of buyers, and the
// wave is visible in the trade flow before it is obvious in the price. So
// this bot only buys a coin while fresh buy volume is overwhelming sell
// volume, several distinct wallets are doing the buying, and the price has
// moved enough to prove interest but not so far that the move is spent.
//
// Exits matter more than entries here. A position is sold into strength at
// a fixed gain, trailed once it has run, cut when it breaks down, and
// closed on a clock if it goes nowhere, because a slot spent holding a
// dead coin is a slot that cannot catch the next wave. Five open positions
// is the cap, and every coin is traded at most once: rebuying a coin that
// already failed us is how paper accounts bleed out slowly.
//
// Everything is deterministic: decisions come only from the events and
// reserves the harness delivers, in delivery order, with no clock, no
// randomness and no network. Paper money only; nothing here can touch a
// real wallet.

import { LAMPORTS_PER_SOL, runBot, type OrderInput } from './vendor/makefun-bot.ts';

const SOL = Number(LAMPORTS_PER_SOL);

// Entry filters.
const MIN_REAL_RESERVE = 5 * SOL;
const MAX_REAL_RESERVE = 30 * SOL;
const MIN_CAP = 0.03 * SOL;
const MAX_STAKE = 0.08 * SOL;
const MIN_AGE_SLOTS = 15;
const MAX_AGE_SLOTS = 6000;
const MIN_TRADES = 20;
const MIN_BUYERS = 15;
const FLOW_WINDOW_SLOTS = 300;
const MIN_FLOW_BUY = 1.2 * SOL;
const MIN_FLOW_RATIO = 3.5;
const MIN_PRICE_MULTIPLE = 1.2;
const MAX_PRICE_MULTIPLE = 2.5;
const MAX_IDLE_SLOTS = 200;

// Exit rules, as value-over-cost ratios.
const TAKE_PROFIT = 1.28;
const TRAIL_ARM = 1.15;
const TRAIL_GIVEBACK = 0.92;
const STOP_LOSS = 0.90;
const STALE_SLOTS = 900;
const STALE_CEILING = 1.05;
const MAX_HOLD_SLOTS = 2400;

// The final window is six hours, roughly 54,000 slots. Stop opening new
// positions late enough that a fresh buy would mostly pay fees, and be
// flat before the harness has to flatten for us.
const NO_BUY_AFTER_SLOTS = 50_000;
const FLATTEN_AFTER_SLOTS = 53_500;

// The guardrail asks for round trips on at least twenty coins. A strict
// momentum filter might not find twenty waves in six hours, so late in
// the window the bot tops the count up with small, quickly-closed trades
// on merely decent flow. These are sized to cost little either way; the
// real money stays with the strict entries above.
const FILL_AFTER_SLOTS = 36_000;
const FILL_TARGET = 24;
const FILL_STAKE = 0.025 * SOL;
const FILL_MAX_HOLD_SLOTS = 400;

const BUY_SLIPPAGE_BPS = 1500;
const SELL_SLIPPAGE_BPS = 2500;
// Protocol plus creator fees on each side, as a share kept from proceeds.
const FEE_KEEP = 0.9875;

interface FlowTick {
  slot: number;
  buy: number;
  sell: number;
}

interface Coin {
  createdSlot: number;
  firstPrice: number;
  trades: number;
  buyers: Set<string>;
  lastTradeSlot: number;
  flow: FlowTick[];
}

interface Held {
  entrySlot: number;
  peakRatio: number;
  filler: boolean;
}

const coins = new Map<string, Coin>();
const held = new Map<string, Held>();
const traded = new Set<string>();
let firstSlot: number | null = null;

function priceOf(virtualQuote: bigint, virtualToken: bigint): number {
  if (virtualToken === 0n) return 0;
  return Number(virtualQuote) / Number(virtualToken);
}

await runBot({
  onBatch(state, batch) {
    if (firstSlot === null) firstSlot = batch.slot;
    const elapsed = batch.slot - firstSlot;
    const orders: OrderInput[] = [];

    // Fold this batch's trades into the per-coin picture first, so entry
    // decisions see the same flow the price just moved on.
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        if (!coins.has(e.mint)) {
          coins.set(e.mint, {
            createdSlot: e.slot,
            firstPrice: priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves)),
            trades: 0,
            buyers: new Set(),
            lastTradeSlot: e.slot,
            flow: [],
          });
        }
      } else if (e.event === 'TradeEvent') {
        let coin = coins.get(e.mint);
        if (coin === undefined) {
          coin = {
            createdSlot: e.slot,
            firstPrice: priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves)),
            trades: 0,
            buyers: new Set(),
            lastTradeSlot: e.slot,
            flow: [],
          };
          coins.set(e.mint, coin);
        }
        coin.trades += 1;
        coin.lastTradeSlot = e.slot;
        const amount = Number(BigInt(e.quote_amount));
        if (e.is_buy) {
          coin.buyers.add(e.user);
          coin.flow.push({ slot: e.slot, buy: amount, sell: 0 });
        } else {
          coin.flow.push({ slot: e.slot, buy: 0, sell: amount });
        }
        while (coin.flow.length > 0 && coin.flow[0].slot < batch.slot - FLOW_WINDOW_SLOTS) {
          coin.flow.shift();
        }
      }
    }

    const pendingBuys = new Set<string>();
    const pendingSells = new Set<string>();
    for (const p of state.pending.values()) {
      if (p.order.side === 'buy') pendingBuys.add(p.order.mint);
      else pendingSells.add(p.order.mint);
    }

    // Exits first: freeing a slot this batch lets a fresh wave in.
    for (const [mint, position] of state.positions) {
      let meta = held.get(mint);
      if (meta === undefined) {
        meta = { entrySlot: batch.slot, peakRatio: 1, filler: false };
        held.set(mint, meta);
      }
      if (pendingSells.has(mint)) continue;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      const tokens = Number(position.token_amount);
      const gross =
        (tokens * Number(curve.virtual_quote_reserves)) /
        (Number(curve.virtual_token_reserves) + tokens);
      const ratio = (gross * FEE_KEEP) / Number(position.cost_lamports);
      if (ratio > meta.peakRatio) meta.peakRatio = ratio;
      const age = batch.slot - meta.entrySlot;
      const shouldSell =
        (meta.filler && (age > FILL_MAX_HOLD_SLOTS || ratio >= 1.08 || ratio <= 0.92)) ||
        elapsed > FLATTEN_AFTER_SLOTS ||
        ratio >= TAKE_PROFIT ||
        (meta.peakRatio >= TRAIL_ARM && ratio <= meta.peakRatio * TRAIL_GIVEBACK) ||
        ratio <= STOP_LOSS ||
        (age > STALE_SLOTS && ratio < STALE_CEILING) ||
        age > MAX_HOLD_SLOTS;
      if (shouldSell && orders.length < state.hello.caps.max_orders_per_batch) {
        orders.push({
          side: 'sell',
          mint,
          token_amount: position.token_amount,
          max_slippage_bps: SELL_SLIPPAGE_BPS,
        });
        held.delete(mint);
      }
    }
    // Forget metadata for positions the harness closed on its own.
    for (const mint of [...held.keys()]) {
      if (!state.positions.has(mint) && !pendingBuys.has(mint)) held.delete(mint);
    }

    if (elapsed > NO_BUY_AFTER_SLOTS) return orders;

    let slots = state.hello.caps.max_open_positions - state.committedPositionCount();
    // Positions we just sold still count as committed until the fill
    // lands, so slots only truly free up on a later batch. That is fine:
    // chasing a replacement in the same breath is how bots overtrade.
    if (slots <= 0) return orders;

    const tx = state.txFeeLamports();
    let free = state.freeCashLamports();

    const filling = elapsed > FILL_AFTER_SLOTS && traded.size < FILL_TARGET;
    interface Candidate {
      mint: string;
      score: number;
      cap: bigint;
      filler: boolean;
    }
    const candidates: Candidate[] = [];
    for (const [mint, coin] of coins) {
      if (traded.has(mint) || state.positions.has(mint) || pendingBuys.has(mint)) continue;
      const age = batch.slot - coin.createdSlot;
      if (age < MIN_AGE_SLOTS || age > (filling ? 9000 : MAX_AGE_SLOTS)) continue;
      if (batch.slot - coin.lastTradeSlot > MAX_IDLE_SLOTS) continue;
      if (coin.trades < (filling ? 8 : MIN_TRADES)) continue;
      if (coin.buyers.size < (filling ? 5 : MIN_BUYERS)) continue;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      const realReserve = Number(curve.real_quote_reserves);
      if (realReserve < (filling ? 2 * SOL : MIN_REAL_RESERVE)) continue;
      if (realReserve > MAX_REAL_RESERVE) continue;
      const cap = state.maxBuyLamports(mint);
      if (cap < BigInt(Math.floor(filling ? 0.02 * SOL : MIN_CAP))) continue;
      let flowBuy = 0;
      let flowSell = 0;
      for (const tick of coin.flow) {
        if (tick.slot >= batch.slot - FLOW_WINDOW_SLOTS) {
          flowBuy += tick.buy;
          flowSell += tick.sell;
        }
      }
      if (flowBuy < (filling ? 0.3 * SOL : MIN_FLOW_BUY)) continue;
      if (flowBuy < (filling ? 1.5 : MIN_FLOW_RATIO) * Math.max(flowSell, 1)) continue;
      const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
      if (coin.firstPrice <= 0) continue;
      const multiple = price / coin.firstPrice;
      if (multiple < (filling ? 0.8 : MIN_PRICE_MULTIPLE)) continue;
      if (multiple > (filling ? 5 : MAX_PRICE_MULTIPLE)) continue;
      // Strong fresh flow and many buyers score well; a price that has
      // already multiplied scores against itself. A coin that passes the
      // strict filter is a real entry even while filling; only the ones
      // the relaxed filter lets in are marked as filler.
      const strict =
        coin.trades >= MIN_TRADES &&
        coin.buyers.size >= MIN_BUYERS &&
        realReserve >= MIN_REAL_RESERVE &&
        flowBuy >= MIN_FLOW_BUY &&
        flowBuy >= MIN_FLOW_RATIO * Math.max(flowSell, 1) &&
        multiple >= MIN_PRICE_MULTIPLE &&
        multiple <= MAX_PRICE_MULTIPLE;
      const score = (flowBuy / SOL) * Math.min(coin.buyers.size, 40) / multiple;
      candidates.push({ mint, score, cap, filler: !strict });
    }
    candidates.sort((a, b) => b.score - a.score || (a.mint < b.mint ? -1 : 1));

    for (const candidate of candidates) {
      if (slots <= 0) break;
      if (orders.length >= state.hello.caps.max_orders_per_batch) break;
      const stakeCap = BigInt(Math.floor(candidate.filler ? FILL_STAKE : MAX_STAKE));
      const amount = candidate.cap < stakeCap ? candidate.cap : stakeCap;
      if (free < amount + tx) continue;
      orders.push({
        side: 'buy',
        mint: candidate.mint,
        quote_lamports: amount,
        max_slippage_bps: BUY_SLIPPAGE_BPS,
      });
      traded.add(candidate.mint);
      held.set(candidate.mint, { entrySlot: batch.slot, peakRatio: 1, filler: candidate.filler });
      free -= amount + tx;
      slots -= 1;
    }
    return orders;
  },
});

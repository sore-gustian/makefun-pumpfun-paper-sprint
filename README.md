# Fresh Flow, Fast Exits

A deterministic paper-trading bot for the make.fun pump.fun replay: it
buys only while fresh buy volume is overwhelming sell volume, and it
sells into strength, on a trailing stop, on a breakdown, or on a clock.

Entry for the make.fun bounty: https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2/sore-gustian/makefun-pumpfun-paper-sprint/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2/sore-gustian/makefun-pumpfun-paper-sprint/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2)

The grader runs `node /bot/main.ts`; the SDK shim in `vendor/` is the
kit's own, vendored byte for byte. Paper money only: no real funds, no
wallet transactions, no network.

Most new coins die quietly, and the ones that run announce themselves in
the trade flow first: many distinct wallets buying, sell volume drowned
out, price up but not yet multiplied into fantasy. This bot waits for
that picture, sizes small against the curve's own cap, and then protects
the exit harder than the entry, because on a bonding curve the way out
disappears faster than the way in. Late in the window it tops up its
round-trip count with small, quickly closed trades, so the strict filter
never has to lower its standards just to qualify.

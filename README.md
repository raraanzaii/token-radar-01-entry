# token-radar-01-entry

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/raraanzaii/token-radar-01-entry/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/raraanzaii/token-radar-01-entry/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar for make.fun's [token-radar-01](https://make.fun/bounty/token-radar-01)
bounty, "Build the best token launch radar". The program reads the sealed
DefiLlama snapshot, finds the protocols that record no token yet, ranks the
qualifying launch candidates by an implied token value, and hands in a
static dashboard: a sortable, filterable board, a detail view for every
protocol with its model breakdown, and a concrete farm plan per row.

## How the model works

No name is special-cased; one formula scores every protocol, calibrated
from the snapshot itself:

- **Calibration.** For every protocol whose token already trades (market
  cap and TVL both recorded, 128 of them), take the ratio market cap / TVL.
  A category's multiple is the median of its ratios, shrunk toward the
  global median (0.214) with a prior weight of 10 samples and clamped to
  [0.03, 2.50], so a category with one wild observation cannot dominate:
  a category's own median outweighs the global one only once it has more
  than ten live tokens behind it.
- **Base value.** `base = TVL x category multiple`.
- **Growth factor.** `1 + 0.35 x clamp(change_7d, -50, +100) / 100` —
  a hot week lifts a protocol by at most 1.35x, a bad week cuts it to 0.825x.
- **Track-record factor.** `1 + 0.25 x min(age in days, 1460) / 1460`,
  where age runs from `listed_at` to the snapshot date: the longer a
  protocol has operated with no token, the more a launch is worth, capped
  at 1.25x. An unrecorded listing date counts as one year.
- **Implied value** is `round(base x growth x track record)`, ranked
  descending, ties broken by slug. The board holds every one of the 40
  watchlist protocols plus the highest-implied other candidates, up to a
  cap of 200 rows. The sealed snapshot holds 198 qualifying candidates —
  342 protocols record no token, and 144 of them are set aside (below) —
  so its board is exactly 198 rows.

The board ranks independent protocols only: products that merely wrap or
stake an asset whose token already trades (and exchanges themselves) are
set aside by the same construction the house used for its watchlist, and
protocols whose token already trades are shown separately in the
dashboard's "already trading" strip at the market's own values.

Each row's farm plan is generated from its own record — category, first
chain, TVL tier and age set the action, the position size, the gas note
and the holding period.

## Revision note (December 2026)

This revision changes no scoring: the model, the board and every output
file are byte-identical to the first entry's run on the sealed snapshot.
What it fixes is the prose around them. The first README stated three
numbers the sealed snapshot does not support — 200 board rows, 129
calibration samples and a 0.205 global median; the snapshot's own figures
are 198 rows, 128 samples and 0.214, and the README above now states
those. The program also gained a guard: before writing the dashboard's
data it checks that the board size the page will state is the board size
it built, and refuses the run otherwise, so a displayed count cannot
drift from the data again. As a robustness check the program was also run
against a fresh DefiLlama fetch (2026-12-03, same construction as the
sealed file): 707 protocols, 186 rows ranked, a clean run — the graded
run still reads the sealed 2026-11-14 snapshot, exactly as the house
froze it.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <path-to-snapshot.json>
```

`--input` also accepts the directory holding `snapshot.json`; without
`--output`, the output directory is `MAKEFUN_OUTPUT_DIR` or `/output`.
The run writes `board.json`, a `dashboard/` (page plus its `rows.js`
data), `screenshots/` and `dossier.json` into the output directory.
Node 22 or later, standard library only; two runs on the same snapshot
write byte-identical output.

---

<sub>Entered on [make.fun](https://make.fun/?ref=kagami-tanaka&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>

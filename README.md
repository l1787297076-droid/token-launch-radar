[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/l1787297076-droid/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/l1787297076-droid/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

# Token Launch Radar (token-radar-01)

A token launch radar for make.fun's token-radar-01 bounty: it reads the sealed
DefiLlama snapshot, ranks every protocol that records no token yet — and is not a
wrapped, staked or bridged product of one that trades — by what its launch would
be worth, and gives each one a concrete farm plan.

**Model `radar-4`** (lib/model.ts), fitted at run time from the snapshot's own
tokenised protocols, never from a hardcoded list of names:

- one scale-normalised pricing: `implied = exp(a + b * log(TVL)) x category
  offset` — a global log-log curve (slope ~0.47) shifted per category by the
  median of its members' winsorised log residuals, shrunk toward the curve with
  weight 8, so a one-member category moves its price by a ninth of that
  member's residual, not by all of it;
- what was tried and dropped, on the record: raw category mcap/TVL medians
  (alone or blended) let a single odd protocol price a whole category and score
  worse in leave-one-out validation; seven-day growth correlates negatively
  with the out-of-sample residual, so it is shown, not priced; age and chain
  count carry no signal either. Exchange tokens are excluded from the
  comparable set: they bend the fitted slope;
- validation is both 5-fold cross-validation and leave-one-out over all 119
  comparable protocols, published on the dashboard: median |log error| 1.22
  (5-fold) and 1.16 (leave-one-out), against 1.64 for a flat TVL multiple and
  1.21 for the bare curve leave-one-out. Every row carries a range of implied
  x exp(+/-the cross-validated error).

The board holds 182 protocols: the whole 40-protocol watchlist plus the early
protocols below the watchlist floor that pass the same product test, extended
with a family rule the snapshot itself supplies (a protocol whose name opens
with the name or symbol of a protocol that actually trades — generic words
excluded — is that family's deployment, not a new launch). Protocols that
already trade are never ranked; they appear in the dashboard's Live view as
the comparable set the model is fitted on.

## Run it

```
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <path-to-snapshot.json>
```

Node 22.18+, standard library only, no network. The program runs deterministically:
two runs write the same bytes. It writes `board.json`, `data.js`, `dashboard/`,
`screenshots/` and `dossier.json` (via `vendor/makefun-board.ts`) to the output
directory (`/output` in the grader, `MAKEFUN_OUTPUT_DIR` outside it).

## Layout

- `main.ts` — the entrypoint: snapshot in, board + dashboard + dossier out
- `lib/model.ts` — the valuation model, the board, the farm plans, the validation
- `dashboard/` — the static page (board, detail views, filters, live view, method)
- `screenshots/` — the board, a detail view and a filtered view
- `vendor/makefun-board.ts` — make.fun's dossier library, vendored unmodified

License: MIT (see LICENSE).

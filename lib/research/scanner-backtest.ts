/**
 * Frozen summary of the scanner's own backtests (signal v6.0.0), copied from research/artifacts/2026-12-19_* (gitignored)
 * and docs/research/BACKTEST_METHODOLOGY.md. Displayed verbatim in the Research view. Update only from a new artifact run.
 */
export interface BacktestSplit { name: string; trades: number; winRate: number; netPerTradePct: number; profitFactor: number }
export interface BacktestBreakdown { name: string; trades: number; winRate: number; netPerTradePct: number }
export interface ScannerBacktest {
  market: "Spot" | "USDT perpetual";
  exchange: string;
  period: string;
  symbols: string;
  costs: string;
  collisionRule: string;
  trades: number;
  signals: number;
  fillRate: number;
  unfilledRate: number;
  winRate: number;
  grossPerTradePct: number;
  netPerTradePct: number;
  ci95: [number, number];
  netR: number;
  profitFactor: number;
  maxDrawdownPct: number;
  totalReturnPct: number;
  splits: BacktestSplit[];
  byDirection: BacktestBreakdown[];
  bySetup: BacktestBreakdown[];
  stress: string[];
  baselines: string[];
}

export const SCANNER_BACKTEST_SIGNAL_VERSION = "v6.0.0";

export const SCANNER_BACKTESTS: ScannerBacktest[] = [
  {
    market: "Spot", exchange: "Binance", period: "2025-12-19 → 2026-12-19 (365 d, step 12 h)", symbols: "10 majors (present-day list: survivorship bias)",
    costs: "Fee 0.10% per side + slippage 0.05%", collisionRule: "Stop first when stop and target hit in the same bar",
    trades: 374, signals: 376, fillRate: 0.9947, unfilledRate: 0.0053, winRate: 0.2807, grossPerTradePct: -0.178, netPerTradePct: -0.477, ci95: [-0.7, -0.242], netR: -0.441, profitFactor: 0.61, maxDrawdownPct: 53.8, totalReturnPct: -53.5,
    splits: [
      { name: "Train", trades: 173, winRate: 0.231, netPerTradePct: -0.788, profitFactor: 0.34 },
      { name: "Validation", trades: 135, winRate: 0.422, netPerTradePct: 0.245, profitFactor: 1.22 },
      { name: "Holdout", trades: 66, winRate: 0.121, netPerTradePct: -1.142, profitFactor: 0.25 },
    ],
    byDirection: [{ name: "Long", trades: 374, winRate: 0.281, netPerTradePct: -0.477 }],
    bySetup: [
      { name: "Liquidity sweep reversal", trades: 332, winRate: 0.286, netPerTradePct: -0.438 },
      { name: "Breakout continuation", trades: 41, winRate: 0.244, netPerTradePct: -0.749 },
      { name: "Mean reversion", trades: 1, winRate: 0, netPerTradePct: -2.296 },
    ],
    stress: ["2× costs: −0.78%/trade", "Fill delayed 2 bars: −0.49%/trade"],
    baselines: ["EMA-trend −0.41%/trade (−62%)", "Buy & hold equal-weight −43.9%", "Buy & hold BTC −40.1%"],
  },
  {
    market: "USDT perpetual", exchange: "Gate", period: "2026-09-10 → 2026-12-19 (100 d, step 8 h)", symbols: "Same 10 majors (survivorship bias; ~104 d of 15m history available)",
    costs: "Fee 0.05% per side + slippage 0.05%; funding applied", collisionRule: "Stop first when stop and target hit in the same bar",
    trades: 379, signals: 380, fillRate: 0.9974, unfilledRate: 0.0026, winRate: 0.3404, grossPerTradePct: 0.066, netPerTradePct: -0.129, ci95: [-0.403, 0.143], netR: -0.065, profitFactor: 0.9, maxDrawdownPct: 21.4, totalReturnPct: -18.5,
    splits: [
      { name: "Train", trades: 264, winRate: 0.394, netPerTradePct: 0.119, profitFactor: 1.11 },
      { name: "Validation", trades: 41, winRate: 0.268, netPerTradePct: -0.519, profitFactor: 0.73 },
      { name: "Holdout", trades: 66, winRate: 0.212, netPerTradePct: -0.557, profitFactor: 0.56 },
    ],
    byDirection: [
      { name: "Short", trades: 285, winRate: 0.421, netPerTradePct: 0.265 },
      { name: "Long", trades: 94, winRate: 0.096, netPerTradePct: -1.325 },
    ],
    bySetup: [
      { name: "Liquidity sweep reversal", trades: 330, winRate: 0.324, netPerTradePct: -0.213 },
      { name: "Breakout continuation", trades: 48, winRate: 0.458, netPerTradePct: 0.455 },
      { name: "Mean reversion", trades: 1, winRate: 0, netPerTradePct: -0.477 },
    ],
    stress: ["2× costs: −0.33%/trade", "Fill delayed 2 bars: −0.33%/trade"],
    baselines: ["EMA-trend +0.28%/trade (+27.8%) beat the scanner", "Buy & hold equal-weight −36.7%", "Buy & hold BTC −41.4%"],
  },
];

export const SCANNER_BACKTEST_VERDICT = "No evidence of positive net edge in either market. Spot 95% CI is entirely negative; perp holdout CI excludes zero (negative). Short windows, 10 symbols, survivorship-biased.";

/** Pre-registered v6.1 rules experiment (docs/research/SIGNAL_RULES_V61.md). Net %/trade after costs; Binance 2022-12 → 2026-11, 10 majors, 12 h steps. */
export interface RulesExperimentRow { market: "Spot" | "USDT perpetual"; variant: string; adopted: boolean; trades: number; all: number; ci95: [number, number]; validation: number; holdout: number; holdoutTrades: number; doubleCosts: number; lsrShare: number }
export const SIGNAL_RULES_V61_ROWS: RulesExperimentRow[] = [
  { market: "Spot", variant: "v6.0.0", adopted: false, trades: 1987, all: -0.383, ci95: [-0.496, -0.278], validation: -0.255, holdout: -0.321, holdoutTrades: 327, doubleCosts: -0.682, lsrShare: 0.9 },
  { market: "Spot", variant: "BTC SMA100 gate", adopted: true, trades: 1236, all: -0.33, ci95: [-0.49, -0.172], validation: -0.119, holdout: -0.171, holdoutTrades: 177, doubleCosts: -0.63, lsrShare: 0.88 },
  { market: "USDT perpetual", variant: "v6.0.0", adopted: false, trades: 3553, all: -0.209, ci95: [-0.29, -0.122], validation: -0.187, holdout: -0.072, holdoutTrades: 743, doubleCosts: -0.408, lsrShare: 0.9 },
  { market: "USDT perpetual", variant: "LSR recency 6×4h", adopted: true, trades: 960, all: -0.058, ci95: [-0.199, 0.086], validation: -0.044, holdout: 0.185, holdoutTrades: 206, doubleCosts: -0.258, lsrShare: 0.07 },
];
export const SIGNAL_RULES_V61_VERDICT = "v6.1.0 rules lose less than v6.0.0 but show no positive edge: spot is negative in every split; perps' whole-period CI includes zero. Choosing H1 for perps among three passing variants was decided after seeing results (by validation, not holdout). Buy & hold returned +113% over the same period.";

export const SPOT_EDGE_V62_NOTE = "Spot follow-up (docs/research/SPOT_EDGE_V62.md): 6 pre-registered filters/exits (top tier, net R:R ≥ 2, relative strength, 3R target, two combos) on the same data plus a 2019–2022 confirmation. None was non-negative after costs; spot stays v6.1.0. The daily BTC trend rule (Extreme) is the only spot approach that held up.";

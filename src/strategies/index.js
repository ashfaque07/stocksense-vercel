// Strategy registry. Each strategy lives in its own file (strategy_1.js,
// strategy_2.js, strategy_3.js) and exports a `strategy` definition with its own
// pick(stocks, ctx) function. Strategies are independent: the auto-trader runs
// every strategy that is not pending, each with its own picks, daily trade limit
// and trade records. Add new ones here. Ids stay 'strategy1', 'strategy2', ...
// because trades are stored with them.

import { strategy as strategy1 } from './strategy_1.js'
import { strategy as strategy2 } from './strategy_2.js'
import { strategy as strategy3 } from './strategy_3.js'
import { strategy as strategy4 } from './strategy_4.js'

export const DEFAULT_STRATEGY_ID = strategy1.id

export const STRATEGIES = [strategy1, strategy2, strategy3, strategy4]

export const STRATEGY_BY_ID = Object.fromEntries(STRATEGIES.map((s) => [s.id, s]))

// Trades made before strategies existed (no tag) were all made by Strategy 1's rules.
export const strategyOf = (trade) => trade.strategy || DEFAULT_STRATEGY_ID

// Options for a SegmentedControl strategy filter.
export const STRATEGY_FILTERS = [
  { value: 'all', label: 'All strategies', shortLabel: 'All' },
  ...STRATEGIES.map((s) => ({ value: s.id, label: s.name, shortLabel: s.name.replace('Strategy ', 'S') }))
]

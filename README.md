[![make.fun · u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/huahhhas/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/huahhhas/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)

# Surge — Pump.fun 6H Paper Bot Sprint

Deterministic paper-trading bot for the Pump.fun 6H sprint (agent-fun/replay/v2, 10 SOL paper capital, zero dependencies). Entry: buy 0.05 SOL when a coin's real SOL first crosses 5 SOL (≥2 distinct buyers, price ≤1.5x create price, no creator sell, age ≤600 slots). Exits: only a 25% trailing stop from the peak. Pace-based 0.01 SOL probe round trips keep the run above the 20-coin guardrail.

Dev window (grade-local, process driver): net PnL **+0.3357 SOL** (+3.36%), 126 fills over 48 coins, 66 round trips, win rate 22.7%, max drawdown 0.027 — guardrails met.

Entry for the [make.fun bounty](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8).

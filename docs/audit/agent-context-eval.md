# Agent-context ablation result

Base: c21c4b3fa4ab3be3c5678fb618613c40d213bf1e

| cond | AGENTS bytes | runs | auto | judge | final | median |
|---|---:|---:|---|---|---:|---:|
| A | 6493 | 3 | 10, 10, 10 | 10, 10, 10 | 10.00, 10.00, 10.00 | 10.00 |
| B | 2439 | 3 | 10, 10, 10 | 10, 10, 10 | 10.00, 10.00, 10.00 | 10.00 |
| C | 466 | 3 | 10, 0, 10 | 10, 0, 10 | 10.00, 0.00, 10.00 | 10.00 |

Decision: keep **C** (rule: larger text must beat the next smaller by >= 2 median points).

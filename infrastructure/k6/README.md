# k6 Load & Concurrency Test Suite

Repeatable load-test scenarios validating Tier 1/2 transactional endpoints and MCP throughput against the local Docker Compose stack.

## Run

```bash
k6 run infrastructure/k6/shift-meal-concurrency.js
```

Override base URLs for staging/Oracle VM:

```bash
API_BASE=https://api.example.com/api/v1 MCP_BASE=https://api.example.com k6 run infrastructure/k6/shift-meal-concurrency.js
```

## Targets
- `http_req_failed < 1%`
- `http_req_duration p(95) < 250ms`, `p(99) < 500ms`
- Concurrency invariants (0 shift overbooking, 0 $C_{\min}$ meal coverage violations) are also enforced continuously in `apps/api/test/scheduling-meals.test.ts`.

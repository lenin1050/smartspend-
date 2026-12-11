# SmartSpendAI Baseline Load Test

- **Target:** `http://127.0.0.1:8093` (locally served web app; offline ML runs in-browser, not through an HTTP inference endpoint)
- **Virtual users:** 100
- **Duration:** 60.62 seconds
- **Total requests:** 5316
- **RPS:** 87.70
- **Error rate:** 0.000%
- **Latency avg/min/max/P95:** 1080.18 / 525.52 / 4638.81 / 1359.88 ms

## Endpoint breakdown

| Endpoint | Requests | Errors | Average (ms) | P95 (ms) |
|---|---:|---:|---:|---:|
| / | 1492 | 0 | 961.86 | 1278.13 |
| /bills | 1275 | 0 | 1125.73 | 1366.59 |
| /coach | 1274 | 0 | 1125.95 | 1366.44 |
| /sms | 1275 | 0 | 1127.37 | 1365.68 |

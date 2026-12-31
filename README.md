# Smart Stock Manager

Inventory management for a Salla store: live stock and sales, product classification, restocking plans, dead stock recovery, purchase orders, alerts, reports and an advisor. Arabic (RTL) and English.

- Free version, one page without a server: [free/index.html](free/index.html). It runs as a Claude artifact and reads Salla through the viewer's connector
- Setup and operation: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)
- Requires Node.js 22 and PostgreSQL 16

## Run locally

```bash
npm ci
```
```bash
cp .env.example .env
```

In `.env` set `DATABASE_URL`, `APP_URL=http://localhost:3000`, `NODE_ENV=development` and `TRUST_PROXY=0`. Then:

```bash
npm start
```

The log prints a setup code. Open the app and use it to create the owner account.

Without Salla credentials the app says that it is not connected and shows no numbers.

## Layout

| Path | Content |
| --- | --- |
| `public/` | One HTML page per section, `assets/css`, `assets/js`. All texts are in `assets/js/i18n.js` |
| `backend/engine/` | Calculations with no database access: metrics, classification, restocking, recovery, finance, alerts, actions |
| `backend/salla/` | Sign-in, sync, webhooks, stock updates sent to Salla |
| `backend/services/` | Stock ledger, purchase orders, reports, exports, imports, notifications, backup, advisor |
| `backend/jobs/` | Scheduled work |
| `database/migrations/` | Schema. New files are applied at start |
| `tests/` | End-to-end tests against a stand-in Salla server |

## How numbers are worked out

- **Average daily sales** = 20% of the 7-day rate + 50% of the 30-day rate + 30% of the 90-day rate. For a sold-out product the days after its last sale are not counted.
- **Safety stock** = service factor × √(average daily sales × lead time), rounded up.
- **Reorder point** = average daily sales × lead time + safety stock.
- **Dead** = in stock with no sale for 60, 90 or 120 days. All limits are in Settings.
- **New** and **inactive** are separate classes, for products too recent to judge and for sold-out products without demand.
- Recovery and restocking amounts are forecasts and are labelled as such. The assumed sell-through rates are in Settings.

## Tests

They need a PostgreSQL database with `test` in its name, which they erase:

```bash
TEST_DATABASE_URL=postgres://ssm:ssm@localhost:5432/ssm_test npm test
```

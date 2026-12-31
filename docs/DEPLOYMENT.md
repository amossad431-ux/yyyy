# Deployment

You need a server with Docker and a domain that points to it. The app must run on one always-on server, because it syncs and sends alerts in the background.

## 1. Settings

```bash
cp .env.example .env
```

Fill in:

| Name | Value |
| --- | --- |
| `DB_PASSWORD` | `openssl rand -hex 24` |
| `APP_DOMAIN` | `stock.example.com` |
| `APP_URL` | `https://stock.example.com` |
| `APP_ENCRYPTION_KEY` | `openssl rand -hex 32`. Keep a copy outside the server |
| `SALLA_*` | From step 2 |

`.env` holds secrets. It is excluded from Git.

## 2. Salla app

In [Salla Partners](https://salla.partners) create a private app, then:

1. OAuth mode: **Custom**. Callback URL: `https://stock.example.com/api/salla/callback`
2. Scopes: read and write products, read orders, offline access.
3. Webhook URL: `https://stock.example.com/api/salla/webhook`. Security strategy: **Signature**. Subscribe to the order and product events.
4. Copy the client id, client secret and webhook secret into `.env`.
5. Set `SALLA_MERCHANT_ID` to your store id, so that no other store can be connected.

## 3. Start

```bash
docker compose up -d --build
```
```bash
docker compose logs app
```

Open the site and enter the setup code from the log to create the owner account. Then open **Salla Integration** and choose **Connect**. The first sync reads products and one year of orders.

## 4. First hour

1. Compare a few products with Salla: quantity, price, cost.
2. Add missing costs (All Products → Import). Products without a cost are left out of capital and profit.
3. Add suppliers with their lead time and minimum order. Until then the default lead time in Settings is used.
4. Check **Settings → Inventory rules**. By default Salla stays the source of quantities. Change this only if you turn off stock deduction in Salla, otherwise every sale is deducted twice.
5. Add a user for each person, with the right role.

## Optional services

- **AI advisor**: `ANTHROPIC_API_KEY` and `ANTHROPIC_MODEL`. Without them the advisor answers common questions from its built-in rules. With them, questions and the store figures needed to answer are sent to Anthropic.
- **Email**: `SMTP_*`. **Telegram**: `TELEGRAM_BOT_TOKEN`, plus the chat id in Settings. **Slack**: `SLACK_WEBHOOK_URL`.

Turn each channel on in Settings and use **Send test message**. After changing `.env`:

```bash
docker compose up -d
```

## Backups

A dump is written daily to the `backups` volume and kept for 14 days. That volume is on the same server, so copy it elsewhere regularly:

```bash
docker compose cp app:/backups ./backups-copy
```

Restore one, with the app stopped. This replaces the current data:

```bash
docker compose stop app
```
```bash
docker compose exec -T db pg_restore -U ssm -d ssm --clean --if-exists --no-owner < backups-copy/FILE.dump
```
```bash
docker compose start app
```

## Update

```bash
git pull && docker compose up -d --build
```

Database changes are applied at start.

## Without Docker

Node.js 22, PostgreSQL 16 with `pg_dump` on the path, an HTTPS reverse proxy, `npm ci --omit=dev`, then `npm start` under a process manager. Set `DATABASE_URL` yourself.

## Problems

| Sign | Check |
| --- | --- |
| "Not connected" | `SALLA_CLIENT_ID`, `SALLA_CLIENT_SECRET` and `APP_ENCRYPTION_KEY` are all set, then connect again |
| Orders arrive late | Webhook URL and secret in Salla. The scheduled sync still picks up missed orders |
| A quantity needs review | It changed in Salla while an update was waiting. Decide in Salla Integration |
| A quantity sent to Salla ends in review for a product managed by branches | The app writes the default branch only. Change the branch quantity in Salla |
| Unlinked order lines | Salla sends order lines without a product id. They are matched by SKU, then by name and option. Give each product or option its own SKU |
| App does not start | `docker compose logs app` names the setting that is wrong |

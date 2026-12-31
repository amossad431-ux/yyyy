CREATE TABLE users (
  id            bigserial PRIMARY KEY,
  name          text NOT NULL,
  email         text NOT NULL,
  password_hash text NOT NULL,
  role          text NOT NULL CHECK (role IN ('owner','inventory_manager','purchasing_manager','warehouse','accountant')),
  active        boolean NOT NULL DEFAULT true,
  last_login_at timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_key ON users (lower(email));

CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  user_id    bigint NOT NULL REFERENCES users ON DELETE CASCADE,
  ip         text,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX sessions_user_idx ON sessions (user_id);

CREATE TABLE settings (
  key        text PRIMARY KEY,
  value      jsonb NOT NULL,
  updated_by bigint REFERENCES users ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE salla_connection (
  id                smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  merchant_id       bigint,
  store_name        text,
  store_domain      text,
  currency          text,
  access_token_enc  text,
  refresh_token_enc text,
  token_expires_at  timestamptz,
  scope             text,
  status            text NOT NULL DEFAULT 'disconnected' CHECK (status IN ('disconnected','connected','error')),
  last_error        text,
  last_ok_at        timestamptz,
  connected_at      timestamptz,
  updated_at        timestamptz NOT NULL DEFAULT now()
);
INSERT INTO salla_connection (id) VALUES (1);

CREATE TABLE suppliers (
  id             bigserial PRIMARY KEY,
  name           text NOT NULL,
  contact_name   text,
  email          text,
  phone          text,
  address        text,
  lead_time_days integer CHECK (lead_time_days >= 0),
  moq            integer CHECK (moq >= 0),
  payment_terms  text,
  notes          text,
  active         boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE products (
  id            bigserial PRIMARY KEY,
  salla_id      bigint UNIQUE,
  name          text NOT NULL,
  image_url     text,
  url           text,
  status        text,
  category      text,
  categories    text[] NOT NULL DEFAULT '{}',
  regular_price numeric(14,2),
  listed_at     timestamptz,             -- when the store says the product was listed
  salla_sold    integer,                 -- lifetime units sold as reported by Salla
  source        text NOT NULL DEFAULT 'salla' CHECK (source IN ('salla','import')),
  is_active     boolean NOT NULL DEFAULT true,
  synced_at     timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- One row per sellable unit: a product variant, or the product itself when it has no variants.
CREATE TABLE items (
  id                bigserial PRIMARY KEY,
  product_id        bigint NOT NULL REFERENCES products ON DELETE CASCADE,
  salla_variant_id  bigint UNIQUE,
  variant_name      text,
  sku               text,
  barcode           text,
  price             numeric(14,2),
  cost              numeric(14,2),
  cost_source       text CHECK (cost_source IN ('salla','import','manual','receipt')),
  unlimited         boolean NOT NULL DEFAULT false,
  available         integer NOT NULL DEFAULT 0,  -- units that can still be sold; open orders are already taken out
  salla_quantity    integer,
  salla_checked_at  timestamptz,
  restocked_at      timestamptz,                 -- last time stock went from zero to positive
  last_received_at  timestamptz,
  min_stock         integer CHECK (min_stock >= 0),
  safety_stock      integer CHECK (safety_stock >= 0),
  lead_time_days    integer CHECK (lead_time_days >= 0),
  moq               integer CHECK (moq >= 0),
  do_not_restock    boolean NOT NULL DEFAULT false,
  is_active         boolean NOT NULL DEFAULT true,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX items_simple_key ON items (product_id) WHERE salla_variant_id IS NULL;
CREATE INDEX items_product_idx ON items (product_id);
CREATE INDEX items_sku_idx ON items (sku);

CREATE TABLE supplier_items (
  supplier_id    bigint NOT NULL REFERENCES suppliers ON DELETE CASCADE,
  item_id        bigint NOT NULL REFERENCES items ON DELETE CASCADE,
  purchase_price numeric(14,2) CHECK (purchase_price >= 0),
  supplier_sku   text,
  moq            integer CHECK (moq >= 0),
  preferred      boolean NOT NULL DEFAULT false,
  PRIMARY KEY (supplier_id, item_id)
);
CREATE UNIQUE INDEX supplier_items_preferred_key ON supplier_items (item_id) WHERE preferred;

-- Append-only stock ledger. items.available always equals the sum of delta.
CREATE TABLE stock_movements (
  id              bigserial PRIMARY KEY,
  item_id         bigint NOT NULL REFERENCES items ON DELETE CASCADE,
  type            text NOT NULL CHECK (type IN ('opening','sale','sale_reversal','salla_sync','receipt','adjustment')),
  quantity        integer NOT NULL,   -- units the event is about
  delta           integer NOT NULL,   -- change to the local balance (0 when Salla already made it)
  balance_after   integer NOT NULL,
  ref_type        text,
  ref_id          text,
  reason          text,
  source          text NOT NULL,
  user_id         bigint REFERENCES users ON DELETE SET NULL,
  idempotency_key text NOT NULL UNIQUE,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX stock_movements_item_idx ON stock_movements (item_id, id DESC);
CREATE INDEX stock_movements_created_idx ON stock_movements (created_at);

CREATE FUNCTION forbid_ledger_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'stock_movements is append-only';
END $$;
CREATE TRIGGER stock_movements_append_only BEFORE UPDATE OF item_id, type, quantity, delta, balance_after, idempotency_key, created_at
  ON stock_movements FOR EACH ROW EXECUTE FUNCTION forbid_ledger_change();
CREATE TRIGGER stock_movements_no_delete BEFORE DELETE ON stock_movements FOR EACH ROW EXECUTE FUNCTION forbid_ledger_change();

-- No customer personal data is stored: only what stock and sales analysis needs.
CREATE TABLE orders (
  id              bigint PRIMARY KEY,   -- Salla order id
  reference_id    bigint,
  status_slug     text,
  status_name     text,
  state           text NOT NULL CHECK (state IN ('sale','pending','void','returned','unmapped')),
  currency        text,
  exchange_rate   numeric(18,8) NOT NULL DEFAULT 1,
  total           numeric(14,2),
  product_total   numeric(14,2),        -- total minus shipping, COD fee and tax
  refund_amount   numeric(14,2) NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL,
  status_changed_at timestamptz NOT NULL DEFAULT now(),
  items_synced_at timestamptz,
  synced_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX orders_created_idx ON orders (created_at);
CREATE INDEX orders_pending_items_idx ON orders (created_at DESC) WHERE items_synced_at IS NULL;

CREATE TABLE order_items (
  id               bigint PRIMARY KEY,  -- Salla order item id
  order_id         bigint NOT NULL REFERENCES orders ON DELETE CASCADE,
  item_id          bigint REFERENCES items ON DELETE SET NULL,
  salla_product_id bigint,
  salla_variant_id bigint,
  sku              text,
  name             text,
  quantity         integer NOT NULL,
  revenue          numeric(14,2) NOT NULL,  -- line revenue after discounts and partial refunds, without tax and shipping
  unit_cost        numeric(14,2),           -- cost recorded when the line was first synced
  deducted_qty     integer NOT NULL DEFAULT 0,
  stock_seq        integer NOT NULL DEFAULT 0
);
CREATE INDEX order_items_order_idx ON order_items (order_id);
CREATE INDEX order_items_item_idx ON order_items (item_id);

CREATE TABLE stock_snapshots (
  day       date NOT NULL,
  item_id   bigint NOT NULL REFERENCES items ON DELETE CASCADE,
  available integer NOT NULL,
  cost      numeric(14,2),
  price     numeric(14,2),
  PRIMARY KEY (day, item_id)
);

CREATE TABLE stock_requests (
  id           bigserial PRIMARY KEY,
  item_id      bigint NOT NULL REFERENCES items ON DELETE CASCADE,
  delta        integer NOT NULL CHECK (delta <> 0),
  reason       text NOT NULL,
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  requested_by bigint REFERENCES users ON DELETE SET NULL,
  reviewed_by  bigint REFERENCES users ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  reviewed_at  timestamptz
);

CREATE TABLE purchase_orders (
  id            bigserial PRIMARY KEY,
  number        text NOT NULL UNIQUE,
  supplier_id   bigint NOT NULL REFERENCES suppliers,
  status        text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','pending','approved','partial','completed','cancelled')),
  expected_date date,
  notes         text,
  created_by    bigint REFERENCES users ON DELETE SET NULL,
  approved_by   bigint REFERENCES users ON DELETE SET NULL,
  approved_at   timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE SEQUENCE purchase_order_number_seq;

CREATE TABLE purchase_order_lines (
  id        bigserial PRIMARY KEY,
  po_id     bigint NOT NULL REFERENCES purchase_orders ON DELETE CASCADE,
  item_id   bigint NOT NULL REFERENCES items,
  quantity  integer NOT NULL CHECK (quantity > 0),
  received  integer NOT NULL DEFAULT 0 CHECK (received >= 0 AND received <= quantity),
  unit_cost numeric(14,2) NOT NULL CHECK (unit_cost >= 0),
  UNIQUE (po_id, item_id)
);

CREATE TABLE purchase_receipts (
  id         bigserial PRIMARY KEY,
  po_id      bigint NOT NULL REFERENCES purchase_orders,
  request_id text NOT NULL UNIQUE,  -- sent by the client so that a double click is one receipt
  lines      jsonb NOT NULL,
  user_id    bigint REFERENCES users ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE recovery_plans (
  id           bigserial PRIMARY KEY,
  item_id      bigint NOT NULL REFERENCES items ON DELETE CASCADE,
  strategy     text NOT NULL CHECK (strategy IN ('discount','bundle','cross_sell','campaign','liquidation')),
  price        numeric(14,2),
  units        integer NOT NULL,
  loss         numeric(14,2) NOT NULL DEFAULT 0,  -- positive when the price is below cost
  details      jsonb NOT NULL DEFAULT '{}',
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  requested_by bigint REFERENCES users ON DELETE SET NULL,
  reviewed_by  bigint REFERENCES users ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  reviewed_at  timestamptz
);

CREATE TABLE alerts (
  id          bigserial PRIMARY KEY,
  item_id     bigint NOT NULL REFERENCES items ON DELETE CASCADE,
  priority    text NOT NULL CHECK (priority IN ('CRITICAL','HIGH','MEDIUM','LOW')),
  triggers    jsonb NOT NULL,
  data        jsonb NOT NULL,
  status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open','acknowledged','resolved')),
  notified_priority text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);
CREATE UNIQUE INDEX alerts_active_key ON alerts (item_id) WHERE status <> 'resolved';

CREATE TABLE sync_runs (
  id          bigserial PRIMARY KEY,
  type        text NOT NULL,
  status      text NOT NULL DEFAULT 'running' CHECK (status IN ('running','success','failed')),
  stats       jsonb NOT NULL DEFAULT '{}',
  error       text,
  trigger     text NOT NULL,
  user_id     bigint REFERENCES users ON DELETE SET NULL,
  started_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX sync_runs_started_idx ON sync_runs (started_at DESC);

CREATE TABLE webhook_events (
  id              bigserial PRIMARY KEY,
  event           text NOT NULL,
  entity_id       bigint,
  dedupe_key      text NOT NULL UNIQUE,
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','done','failed','ignored')),
  attempts        integer NOT NULL DEFAULT 0,
  error           text,
  received_at     timestamptz NOT NULL DEFAULT now(),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  processed_at    timestamptz
);
CREATE INDEX webhook_events_pending_idx ON webhook_events (next_attempt_at) WHERE status = 'pending';

-- Stock changes made in this app that still have to reach Salla.
CREATE TABLE salla_outbox (
  id              bigserial PRIMARY KEY,
  item_id         bigint NOT NULL REFERENCES items ON DELETE CASCADE,
  delta           integer NOT NULL,
  base_quantity   integer,
  target_quantity integer,
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','done','review','cancelled')),
  attempts        integer NOT NULL DEFAULT 0,
  error           text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  done_at         timestamptz
);
CREATE INDEX salla_outbox_open_idx ON salla_outbox (item_id) WHERE status IN ('pending','review');

CREATE TABLE reports (
  id           bigserial PRIMARY KEY,
  type         text NOT NULL CHECK (type IN ('daily','weekly','monthly')),
  period_start date NOT NULL,
  period_end   date NOT NULL,
  data         jsonb NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (type, period_start)
);

CREATE TABLE activity_log (
  id         bigserial PRIMARY KEY,
  user_id    bigint REFERENCES users ON DELETE SET NULL,
  action     text NOT NULL,
  entity     text,
  entity_id  text,
  details    jsonb NOT NULL DEFAULT '{}',
  ip         text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX activity_log_created_idx ON activity_log (created_at DESC);

CREATE TABLE advisor_messages (
  id         bigserial PRIMARY KEY,
  user_id    bigint NOT NULL REFERENCES users ON DELETE CASCADE,
  question   text NOT NULL,
  answer     text NOT NULL,
  engine     text NOT NULL CHECK (engine IN ('ai','rules')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE import_batches (
  id         bigserial PRIMARY KEY,
  kind       text NOT NULL,
  filename   text,
  rows       jsonb NOT NULL,
  status     text NOT NULL DEFAULT 'preview' CHECK (status IN ('preview','done')),
  user_id    bigint REFERENCES users ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

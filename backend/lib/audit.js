import { pool } from '../db.js';

export const audit = (req, action, entity, entityId, details = {}, client = pool) =>
  client.query('INSERT INTO activity_log (user_id, action, entity, entity_id, details, ip) VALUES ($1,$2,$3,$4,$5,$6)',
    [req?.user?.id ?? null, action, entity ?? null, entityId == null ? null : String(entityId), JSON.stringify(details), req?.ip ?? null]);

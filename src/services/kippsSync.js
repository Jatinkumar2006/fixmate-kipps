/**
 * Failure-safe Kipps Contact sync + persistent retry queue.
 *
 * Rule: If Kipps is down or returns an error, FixMate NEVER loses a complaint or approval.
 * Failed syncs are saved into `kipps_sync_queue` with exponential backoff and retried
 * by `processSyncQueue()` (callable manually or by the Phase 6 scheduler).
 */

const defaultDb = require('../db');
const defaultKipps = require('./kipps');

function createKippsSyncService({ db = defaultDb, kipps = defaultKipps } = {}) {
  async function enqueueSync({ entityType, entityId, phone, name, payload, lastError = null, maxAttempts = 5 }) {
    const nextRetry = new Date(Date.now() + 60 * 1000); // 1st retry in 1 minute
    const result = await db.query(
      `INSERT INTO kipps_sync_queue
        (entity_type, entity_id, phone, name, payload_json, attempts, max_attempts, status, last_error, next_retry_at)
       VALUES (?, ?, ?, ?, ?, 1, ?, 'pending', ?, ?)`,
      [
        entityType,
        entityId,
        phone,
        name || null,
        JSON.stringify(payload || {}),
        maxAttempts,
        lastError ? String(lastError).slice(0, 255) : null,
        nextRetry,
      ]
    );
    return result.insertId;
  }

  /**
   * Attempt Contact upsert immediately. On real failure (network/HTTP error),
   * enqueue into `kipps_sync_queue` so it is retried later without losing state.
   */
  async function syncContactSafe({ entityType, entityId, phone, name, upsertPayload }) {
    const res = await kipps.upsertContact({ phone, name, ...upsertPayload });

    if (res.ok) {
      return {
        ok: true,
        queued: false,
        syncStatus: 'synced',
        contactId: res.contactId || null,
        stage: res.stage || upsertPayload.stage || null,
        stageTag: res.stageTag || null,
      };
    }

    if (res.skipped) {
      return {
        ok: false,
        skipped: true,
        queued: false,
        syncStatus: 'skipped_no_key',
        contactId: res.contactId || null,
      };
    }

    // Real failure — save to retry queue
    let queueId = null;
    try {
      queueId = await enqueueSync({
        entityType,
        entityId,
        phone,
        name,
        payload: upsertPayload,
        lastError: res.error || 'sync_failed',
      });
    } catch {
      // Never throw and lose the ticket even if retry queue insert fails
    }

    return {
      ok: false,
      skipped: false,
      queued: Boolean(queueId),
      queueId,
      syncStatus: 'queued_retry',
      error: res.error || 'sync_failed',
      contactId: res.contactId || null,
    };
  }

  /**
   * Process pending retries whose `next_retry_at <= NOW()`.
   */
  async function processSyncQueue({ limit = 20 } = {}) {
    const dueRows = await db.query(
      `SELECT id, entity_type, entity_id, phone, name, payload_json, attempts, max_attempts
       FROM kipps_sync_queue
       WHERE status = 'pending' AND next_retry_at <= NOW()
       ORDER BY id ASC
       LIMIT ?`,
      [Number(limit)]
    );

    let synced = 0;
    let rescheduled = 0;
    let failed = 0;

    for (const row of dueRows) {
      let payload = {};
      try {
        payload = typeof row.payload_json === 'string' ? JSON.parse(row.payload_json) : (row.payload_json || {});
      } catch {
        payload = {};
      }

      const res = await kipps.upsertContact({
        phone: row.phone,
        name: row.name,
        ...payload,
      });

      if (res.ok) {
        await db.query(
          "UPDATE kipps_sync_queue SET status = 'synced', last_error = NULL WHERE id = ?",
          [row.id]
        );
        if (row.entity_type === 'resident' && row.entity_id) {
          await db.query(
            "UPDATE residents SET kipps_contact_id = COALESCE(?, kipps_contact_id), kipps_sync_status = 'synced' WHERE id = ?",
            [res.contactId || null, row.entity_id]
          );
        }
        synced++;
        continue;
      }

      const nextAttempts = Number(row.attempts) + 1;
      const errMsg = String(res.error || res.reason || 'sync_failed').slice(0, 255);

      if (nextAttempts >= Number(row.max_attempts)) {
        await db.query(
          "UPDATE kipps_sync_queue SET status = 'failed', attempts = ?, last_error = ? WHERE id = ?",
          [nextAttempts, errMsg, row.id]
        );
        failed++;
      } else {
        // Exponential backoff: 2m, 4m, 8m, 16m... capped at 60m
        const backoffMinutes = Math.min(60, Math.pow(2, nextAttempts));
        const nextRetryAt = new Date(Date.now() + backoffMinutes * 60 * 1000);
        await db.query(
          'UPDATE kipps_sync_queue SET attempts = ?, last_error = ?, next_retry_at = ? WHERE id = ?',
          [nextAttempts, errMsg, nextRetryAt, row.id]
        );
        rescheduled++;
      }
    }

    return {
      processed: dueRows.length,
      synced,
      rescheduled,
      failed,
    };
  }

  return { enqueueSync, syncContactSafe, processSyncQueue };
}

module.exports = { createKippsSyncService, ...createKippsSyncService() };

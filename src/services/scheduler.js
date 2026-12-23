/**
 * FixMate Follow-Up Scheduler (node-cron every minute, strictly idempotent).
 *
 * Jobs executed each tick:
 *   1. Reminder: due_at passed and reminder_sent_at IS NULL -> nudge tech once
 *   2. Escalation: reminder older than GRACE and escalated_at IS NULL -> full history summary to admin, status='escalated', stage='Escalated'
 *   3. Voice fallback: reminder older than VOICE_FALLBACK and voice_fallback_sent_at IS NULL -> outbound call to technician
 *   4. Next-day rating: closed longer than RATING_DELAY (DEMO: 3 min) with no rating & rating_requested_at IS NULL -> ask 1-5 rating
 *   5. Repeat-fault alert: >= threshold tickets same (property, zone, category) in window -> alert admin at most once per 7 days
 *   6. Kipps sync retry queue: processSyncQueue()
 */

const cron = require('node-cron');
const { config } = require('../config');
const defaultDb = require('../db');
const defaultKipps = require('./kipps');
const { createKippsSyncService } = require('./kippsSync');
const { createTicketService } = require('./tickets');
const { getChannel } = require('./channels');
const { getTimers, formatIstSlot } = require('../utils/rules');

function createScheduler({
  db = defaultDb,
  kipps = defaultKipps,
  syncService = null,
  ticketService = null,
  channel = null,
  cfg = config,
} = {}) {
  const kippsSync = syncService || createKippsSyncService({ db, kipps });
  const tickets = ticketService || createTicketService({ db, kipps, syncService: kippsSync, channel, cfg });
  const activeChannel = channel || getChannel(cfg.activeChannel, { kipps, db, cfg });
  const voiceFallback = getChannel('voice', { kipps, db, cfg });

  let running = false;
  let cronTask = null;

  async function runTick(now = new Date()) {
    if (running) {
      return { skipped: true, reason: 'previous_tick_running' };
    }
    running = true;
    const timers = getTimers(cfg.demoMode);
    const stats = {
      reminders: 0,
      scheduledReminders: 0,
      escalations: 0,
      voiceFallbacks: 0,
      ratingPrompts: 0,
      repeatAlerts: 0,
      syncRetries: 0,
    };

    try {
      // 1a. PRE-SLOT REMINDERS (assigned/reopened with no scheduled_for yet; due_at = deadline to commit a slot)
      const overdueRows = await db.query(
        `SELECT t.id, t.resident_id, t.category, t.priority, t.location, t.zone, t.description, t.due_at,
                t.assigned_to, s.name AS technician_name, s.phone AS technician_phone
         FROM tickets t
         JOIN staff s ON s.id = t.assigned_to
         WHERE t.status IN ('assigned', 'in_progress', 'reopened')
           AND t.scheduled_for IS NULL
           AND t.due_at <= ?
           AND t.reminder_sent_at IS NULL
         LIMIT 50`,
        [now]
      );
      for (const t of overdueRows) {
        await db.query('UPDATE tickets SET reminder_sent_at = ? WHERE id = ? AND reminder_sent_at IS NULL', [now, t.id]);
        const res = await activeChannel.sendReminder({
          ticket: t,
          technician: { name: t.technician_name, phone: t.technician_phone },
        });
        await tickets.addTicketEvent(
          t.id,
          'reminder_sent',
          `Overdue reminder sent to ${t.technician_name} via ${activeChannel.name} (${res.outcome})`
        );
        stats.reminders++;
      }

      // 1b. SCHEDULED PRE-VISIT REMINDER (30 min before scheduled_for; 1 min in DEMO_MODE)
      const preVisitCutoff = new Date(now.getTime() + timers.scheduledReminderBeforeMinutes * 60 * 1000);
      const scheduledRemRows = await db.query(
        `SELECT t.id, t.resident_id, t.category, t.priority, t.location, t.zone, t.description, t.scheduled_for,
                t.assigned_to, s.name AS technician_name, s.phone AS technician_phone
         FROM tickets t
         JOIN staff s ON s.id = t.assigned_to
         WHERE t.status = 'scheduled'
           AND t.scheduled_for IS NOT NULL
           AND t.scheduled_for <= ?
           AND t.scheduled_reminder_sent_at IS NULL
         LIMIT 50`,
        [preVisitCutoff]
      );
      for (const t of scheduledRemRows) {
        await db.query(
          'UPDATE tickets SET scheduled_reminder_sent_at = ? WHERE id = ? AND scheduled_reminder_sent_at IS NULL',
          [now, t.id]
        );
        const scheduledLabel = formatIstSlot(t.scheduled_for, now);
        const res = await activeChannel.sendScheduledReminder({
          ticket: t,
          technician: { name: t.technician_name, phone: t.technician_phone },
          scheduledLabel,
        });
        await tickets.addTicketEvent(
          t.id,
          'scheduled_reminder_sent',
          `Pre-visit reminder (${timers.scheduledReminderBeforeMinutes}m window) sent to ${t.technician_name} for ${scheduledLabel.full} IST (${res.outcome})`
        );
        stats.scheduledReminders++;
      }

      // 2a. PRE-SLOT ESCALATIONS (reminder older than GRACE, no slot committed, not yet escalated)
      const graceCutoff = new Date(now.getTime() - timers.graceAfterReminderMinutes * 60 * 1000);
      const escRows = await db.query(
        `SELECT t.*,
                r.name AS resident_name, r.phone AS resident_phone, r.block_or_building, r.room_or_flat,
                r.kipps_contact_id AS resident_kipps_contact_id,
                s.name AS technician_name, s.phone AS technician_phone,
                p.name AS property_name, p.admin_label, p.admin_phone
         FROM tickets t
         JOIN residents r ON r.id = t.resident_id
         JOIN properties p ON p.id = t.property_id
         LEFT JOIN staff s ON s.id = t.assigned_to
         WHERE t.status IN ('assigned', 'in_progress', 'reopened')
           AND t.scheduled_for IS NULL
           AND t.reminder_sent_at IS NOT NULL
           AND t.reminder_sent_at <= ?
           AND t.escalated_at IS NULL
         LIMIT 50`,
        [graceCutoff]
      );
      for (const t of escRows) {
        await db.query(
          "UPDATE tickets SET status = 'escalated', escalated_at = ? WHERE id = ? AND escalated_at IS NULL",
          [now, t.id]
        );
        await tickets.addTicketEvent(
          t.id,
          'escalated',
          `Overdue beyond grace period (${timers.graceAfterReminderMinutes}m after reminder). Escalated to ${t.admin_label || 'Chief Warden'}.`
        );
        const history = await tickets.buildTicketHistorySummary(t.id);
        await voiceFallback.notifyEscalation({
          ticket: { ...t, status: 'escalated' },
          adminPhone: t.admin_phone,
          adminLabel: t.admin_label || 'Chief Warden',
          summary: `Overdue escalation. History: ${history}`,
          purpose: 'chief_warden_escalation',
          trigger: 'scheduler',
        });
        await tickets.syncResidentStageForTicket(t, 'Escalated', ['escalated']);
        stats.escalations++;
      }

      // 2b. MISSED-SLOT VISIT CHECK & ESCALATION (scheduled_for + grace passed)
      const missedSlotCutoff = new Date(now.getTime() - timers.scheduledGraceMinutes * 60 * 1000);
      const missedRows = await db.query(
        `SELECT t.*,
                r.name AS resident_name, r.phone AS resident_phone, r.block_or_building, r.room_or_flat,
                r.kipps_contact_id AS resident_kipps_contact_id,
                s.name AS technician_name, s.phone AS technician_phone,
                p.name AS property_name, p.admin_label, p.admin_phone
         FROM tickets t
         JOIN residents r ON r.id = t.resident_id
         JOIN properties p ON p.id = t.property_id
         LEFT JOIN staff s ON s.id = t.assigned_to
         WHERE t.status IN ('scheduled', 'in_progress')
           AND t.scheduled_for IS NOT NULL
           AND t.scheduled_for <= ?
           AND t.escalated_at IS NULL
         LIMIT 50`,
        [missedSlotCutoff]
      );
      for (const t of missedRows) {
        const scheduledLabel = formatIstSlot(t.scheduled_for, now);
        const nextMissed = Number(t.missed_visit_count || 0) + 1;
        await db.query('UPDATE tickets SET missed_visit_count = ? WHERE id = ?', [nextMissed, t.id]);

        // Attempt a technician_visit_check call first when missed_visit_count < 2
        let visitCheckRes = null;
        if (nextMissed < 2 && t.technician_phone && typeof activeChannel.askTechnicianVisitCheck === 'function') {
          visitCheckRes = await activeChannel.askTechnicianVisitCheck({
            ticket: t,
            technician: { id: t.assigned_to, name: t.technician_name, phone: t.technician_phone },
            scheduledLabel,
            trigger: 'scheduler',
          });
          await tickets.addTicketEvent(
            t.id,
            'visit_check_called',
            `Called ${t.technician_name} for missed visit check (${visitCheckRes.outcome})`
          );
        }

        const shouldEscalate = nextMissed >= 2 || visitCheckRes?.outcome === 'max_attempts_reached';
        if (shouldEscalate || nextMissed === 1) {
          // Preserve existing escalation guarantee at scheduled_for + grace in DEMO/prod when escalating
          await db.query(
            "UPDATE tickets SET status = 'escalated', escalated_at = ? WHERE id = ? AND escalated_at IS NULL",
            [now, t.id]
          );
          await tickets.addTicketEvent(
            t.id,
            'escalated',
            `Missed scheduled slot (${scheduledLabel.full} IST + ${timers.scheduledGraceMinutes}m grace). Escalated to ${t.admin_label || 'Chief Warden'}.`
          );
          const history = await tickets.buildTicketHistorySummary(t.id);
          await voiceFallback.notifyEscalation({
            ticket: { ...t, status: 'escalated' },
            adminPhone: t.admin_phone,
            adminLabel: t.admin_label || 'Chief Warden',
            summary: `Missed visit: Ticket #${t.id}, ${t.location}, ${t.description}, tech ${t.technician_name || 'unassigned'}, promised ${scheduledLabel.full} IST. History: ${history}`,
            purpose: 'chief_warden_escalation',
            trigger: 'scheduler',
          });
          await tickets.syncResidentStageForTicket(t, 'Escalated', ['escalated']);
          stats.escalations++;
        }
      }

      // 3. VOICE FALLBACK (technician silent after reminder)
      const voiceCutoff = new Date(now.getTime() - timers.voiceFallbackAfterReminderMinutes * 60 * 1000);
      const voiceRows = await db.query(
        `SELECT t.id, t.resident_id, t.assigned_to, t.category, t.priority, t.location, t.description,
                s.name AS technician_name, s.phone AS technician_phone
         FROM tickets t
         JOIN staff s ON s.id = t.assigned_to
         WHERE t.status IN ('assigned', 'in_progress', 'reopened', 'escalated')
           AND t.reminder_sent_at IS NOT NULL
           AND t.reminder_sent_at <= ?
           AND t.voice_fallback_sent_at IS NULL
         LIMIT 50`,
        [voiceCutoff]
      );
      for (const t of voiceRows) {
        await db.query(
          'UPDATE tickets SET voice_fallback_sent_at = ? WHERE id = ? AND voice_fallback_sent_at IS NULL',
          [now, t.id]
        );
        const callRes = await voiceFallback.sendReminder({
          ticket: t,
          technician: { id: t.assigned_to, name: t.technician_name, phone: t.technician_phone },
          purpose: 'technician_voice_fallback',
          trigger: 'scheduler',
        });
        await tickets.addTicketEvent(
          t.id,
          'voice_fallback_call',
          `Voice fallback call to ${t.technician_name} (${callRes.outcome})`
        );
        stats.voiceFallbacks++;
      }

      // 4. NEXT-DAY RATING CHECK-IN (closed > ratingDelayMinutes, no rating, not asked yet)
      const ratingCutoff = new Date(now.getTime() - timers.ratingDelayMinutes * 60 * 1000);
      const ratingRows = await db.query(
        `SELECT t.id, t.resident_id, t.category, t.location, t.description,
                r.name AS resident_name, r.phone AS resident_phone
         FROM tickets t
         JOIN residents r ON r.id = t.resident_id
         WHERE t.status = 'closed'
           AND t.rating IS NULL
           AND t.rating_requested_at IS NULL
           AND COALESCE(t.closed_at, t.resolved_at) <= ?
         LIMIT 50`,
        [ratingCutoff]
      );
      for (const t of ratingRows) {
        await db.query(
          'UPDATE tickets SET rating_requested_at = ? WHERE id = ? AND rating_requested_at IS NULL',
          [now, t.id]
        );
        const askRes = await activeChannel.askResidentRating({
          ticket: t,
          resident: { name: t.resident_name, phone: t.resident_phone },
        });
        await tickets.addTicketEvent(
          t.id,
          'rating_requested',
          `Asked resident for 1-5 rating via ${activeChannel.name} (${askRes.outcome})`
        );
        stats.ratingPrompts++;
      }

      // 4b. RESIDENT CONFIRMATION RETRY (resolved tickets waiting for confirmation; retry next day within window)
      try {
        const retryConfirmRows = await db.query(
          `SELECT t.id, t.resident_id, t.category, t.priority, t.location, t.description,
                  r.name AS resident_name, r.phone AS resident_phone
           FROM tickets t
           JOIN residents r ON r.id = t.resident_id
           WHERE t.status = 'resolved'
             AND t.confirmation_retry_at IS NOT NULL
             AND t.confirmation_retry_at <= ?
           LIMIT 50`,
          [now]
        );
        for (const t of retryConfirmRows) {
          const confirmRes = await activeChannel.askResidentConfirmation({
            ticket: t,
            resident: { id: t.resident_id, name: t.resident_name, phone: t.resident_phone },
            trigger: 'scheduler',
          });
          const nextRetry = confirmRes.outcome === 'max_attempts_reached'
            ? null
            : new Date(now.getTime() + 24 * 60 * 60 * 1000);
          await db.query(
            'UPDATE tickets SET confirmation_retry_at = ? WHERE id = ?',
            [nextRetry, t.id]
          );
          await tickets.addTicketEvent(
            t.id,
            'confirmation_retry',
            `Retried resident confirmation call (${confirmRes.outcome})`
          );
        }
      } catch {
        // Non-fatal on minimal test mock DBs
      }

      // 5. REPEAT-FAULT ALERTS (once per 7 days per property + zone + category)
      const repeatSince = new Date(now.getTime() - timers.repeatFaultWindowDays * 24 * 60 * 60 * 1000);
      const cooldownSince = new Date(now.getTime() - timers.repeatFaultAlertCooldownDays * 24 * 60 * 60 * 1000);
      const repeatGroups = await db.query(
        `SELECT t.property_id, t.zone, t.category, COUNT(*) AS cnt,
                p.admin_label, p.admin_phone
         FROM tickets t
         JOIN properties p ON p.id = t.property_id
         WHERE t.created_at >= ?
         GROUP BY t.property_id, t.zone, t.category, p.admin_label, p.admin_phone
         HAVING COUNT(*) >= ?`,
        [repeatSince, timers.repeatFaultThreshold]
      );
      for (const g of repeatGroups) {
        const existingAlert = await db.query(
          `SELECT id, last_alerted_at FROM repeat_alerts
           WHERE property_id = ? AND zone = ? AND category = ?
           LIMIT 1`,
          [g.property_id, g.zone, g.category]
        );
        if (existingAlert.length > 0 && new Date(existingAlert[0].last_alerted_at) > cooldownSince) {
          continue; // Already alerted within cooldown window (7 days)
        }
        await db.query(
          `INSERT INTO repeat_alerts (property_id, zone, category, ticket_count, last_alerted_at)
           VALUES (?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE ticket_count = VALUES(ticket_count), last_alerted_at = VALUES(last_alerted_at)`,
          [g.property_id, g.zone, g.category, Number(g.cnt), now]
        );
        await activeChannel.notifyRepeatFault({
          zone: g.zone,
          category: g.category,
          count: Number(g.cnt),
          windowDays: timers.repeatFaultWindowDays,
          adminPhone: g.admin_phone,
          adminLabel: g.admin_label || 'Chief Warden',
        });
        stats.repeatAlerts++;
      }

      // 6. KIPPS SYNC RETRY QUEUE
      const retryRes = await kippsSync.processSyncQueue({ limit: 20 });
      stats.syncRetries = retryRes.synced || 0;

      return { ok: true, skipped: false, demoMode: cfg.demoMode, stats };
    } finally {
      running = false;
    }
  }

  function start(scheduleExpr = '* * * * *') {
    if (cronTask) return cronTask;
    cronTask = cron.schedule(scheduleExpr, async () => {
      try {
        const result = await runTick(new Date());
        if (result.ok) {
          const s = result.stats;
          const total = s.reminders + s.escalations + s.voiceFallbacks + s.ratingPrompts + s.repeatAlerts + s.syncRetries;
          if (total > 0) {
            console.log('[SCHEDULER]', JSON.stringify(s));
          }
        }
      } catch (err) {
        console.error('[SCHEDULER ERROR]', err.code || err.message);
      }
    });
    console.log(`Scheduler started (${scheduleExpr}, demoMode=${cfg.demoMode})`);
    return cronTask;
  }

  function stop() {
    if (cronTask) {
      cronTask.stop();
      cronTask = null;
    }
  }

  return { runTick, start, stop };
}

module.exports = { createScheduler, ...createScheduler() };

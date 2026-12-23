(() => {
  const loginView = document.getElementById('login-view');
  const consoleView = document.getElementById('console-view');
  const loginForm = document.getElementById('login-form');
  const loginAlert = document.getElementById('login-alert');
  const globalAlert = document.getElementById('global-alert');
  const rolePill = document.getElementById('role-pill');
  const logoutBtn = document.getElementById('logout-btn');
  const pendingTopBtn = document.getElementById('pending-top-btn');
  const pendingTopCount = document.getElementById('pending-top-count');
  const tabPendingBadge = document.getElementById('tab-pending-badge');

  const statOpen = document.getElementById('stat-open');
  const statLate = document.getElementById('stat-late');
  const statEscalated = document.getElementById('stat-escalated');
  const statFixed = document.getElementById('stat-fixed');
  const statPending = document.getElementById('stat-pending');

  const escalatedList = document.getElementById('escalated-list');
  const repeatList = document.getElementById('repeat-list');
  const ticketsSlips = document.getElementById('tickets-slips');
  const residentsTbody = document.getElementById('residents-tbody');
  const staffTbody = document.getElementById('staff-tbody');
  const auditTbody = document.getElementById('audit-tbody');
  const callsTbody = document.getElementById('calls-tbody');
  const propertiesSettings = document.getElementById('properties-settings');
  const csvProperty = document.getElementById('csv-property');
  const csvResult = document.getElementById('csv-result');

  const ticketModal = document.getElementById('ticket-modal');
  const tmTitle = document.getElementById('tm-title');
  const tmMeta = document.getElementById('tm-meta');
  const tmActivity = document.getElementById('tm-activity');

  const callsShowPhones = document.getElementById('calls-show-phones');
  const callsFilterForm = document.getElementById('calls-filter-form');
  const auditFilterForm = document.getElementById('audit-filter-form');

  const editModal = document.getElementById('edit-modal');
  const editForm = document.getElementById('edit-approve-form');

  const actionModal = document.getElementById('action-modal');
  const actionTitle = document.getElementById('action-title');
  const actionDesc = document.getElementById('action-desc');
  const actionForm = document.getElementById('action-form');
  const actionReasonWrap = document.getElementById('action-reason-wrap');
  const actionReasonInput = document.getElementById('action-reason');
  const actionCancelBtn = document.getElementById('action-cancel-btn');
  const actionConfirmBtn = document.getElementById('action-confirm-btn');

  const ticketFilterForm = document.getElementById('ticket-filter-form');
  const residentFilterForm = document.getElementById('resident-filter-form');

  let pendingActionHandler = null;

  function showAlert(el, type, msg) {
    el.className = el === globalAlert ? `alert alert-${type} global-notice` : `alert alert-${type}`;
    el.textContent = msg;
  }

  function hideAlert(el) {
    el.className = el === globalAlert ? 'alert hidden global-notice' : 'alert hidden';
    el.textContent = '';
  }

  async function withBusy(btn, busyLabel, fn) {
    if (!btn) return fn();
    const prevText = btn.textContent;
    const prevDisabled = btn.disabled;
    btn.disabled = true;
    btn.textContent = busyLabel;
    try {
      return await fn();
    } finally {
      btn.disabled = prevDisabled;
      btn.textContent = prevText;
    }
  }

  function friendlyError(err, fallbackAction = 'Please try again in a moment.') {
    const msg = String(err?.message || '').trim();
    if (!msg) return `Something went wrong. ${fallbackAction}`;
    if (/session expired/i.test(msg)) return 'Your session ended. Please sign in again.';
    if (/failed to fetch|network/i.test(msg)) return 'Could not reach the server. Check your internet connection and click Refresh.';
    return `${msg}${/[.!?]$/.test(msg) ? '' : '.'}`;
  }

  function formatSchedulerSummary(res) {
    if (res && res.skipped) {
      return 'A follow-up check is already running. Please wait a few seconds and try again.';
    }
    const s = (res && res.stats) || {};
    const phrases = [
      [Number(s.reminders || 0), 'reminder sent to a technician', 'reminders sent to technicians'],
      [Number(s.scheduledReminders || 0), 'visit reminder sent', 'visit reminders sent'],
      [Number(s.escalations || 0), 'ticket passed to the Chief Warden', 'tickets passed to the Chief Warden'],
      [Number(s.voiceFallbacks || 0), 'follow-up call placed to a silent technician', 'follow-up calls placed to silent technicians'],
      [Number(s.ratingPrompts || 0), 'rating request sent', 'rating requests sent'],
      [Number(s.repeatAlerts || 0), 'repeat-problem alert sent', 'repeat-problem alerts sent'],
      [Number(s.syncRetries || 0), 'contact updated in Kipps', 'contacts updated in Kipps'],
    ]
      .filter(([count]) => count > 0)
      .map(([count, singular, plural]) => `${count} ${count === 1 ? singular : plural}`);

    if (phrases.length === 0) {
      return 'Follow-up check finished. Nothing needed action right now.';
    }
    return `Follow-up check finished: ${phrases.join(', ')}.`;
  }

  function openActionModal({ title, description, confirmLabel = 'Confirm', danger = false, askReason = false, defaultReason = '', onConfirm }) {
    actionTitle.textContent = title;
    actionDesc.textContent = description;
    actionConfirmBtn.textContent = confirmLabel;
    actionConfirmBtn.className = danger ? 'btn-danger' : 'go';
    actionReasonWrap.classList.toggle('hidden', !askReason);
    actionReasonInput.value = askReason ? defaultReason : '';
    pendingActionHandler = onConfirm;
    actionModal.classList.remove('hidden');
    if (askReason) actionReasonInput.focus();
  }

  function closeActionModal() {
    actionModal.classList.add('hidden');
    pendingActionHandler = null;
  }

  actionCancelBtn.addEventListener('click', closeActionModal);
  actionForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const handler = pendingActionHandler;
    const reason = actionReasonInput.value.trim();
    if (!handler) {
      closeActionModal();
      return;
    }
    await withBusy(actionConfirmBtn, 'Working…', async () => {
      try {
        await handler(reason);
        closeActionModal();
      } catch (err) {
        showAlert(globalAlert, 'error', friendlyError(err));
      }
    });
  });

  function makePill(text, cls = '') {
    const span = document.createElement('span');
    span.className = cls ? `pill ${cls}` : 'pill';
    span.textContent = text;
    return span;
  }

  function makeCell(textOrNode, cls = '') {
    const td = document.createElement('td');
    if (cls) td.className = cls;
    if (textOrNode instanceof Node) td.appendChild(textOrNode);
    else td.textContent = textOrNode === null || textOrNode === undefined ? '' : String(textOrNode);
    return td;
  }

  function statusPillClass(status) {
    if (status === 'escalated') return 'pill-bad';
    if (status === 'reopened' || status === 'open') return 'pill-warn';
    if (status === 'resolved' || status === 'closed') return 'pill-ok';
    return 'pill-role';
  }

  function priorityPillClass(priority) {
    if (priority === 'safety') return 'pill-bad';
    if (priority === 'urgent') return 'pill-warn';
    return '';
  }

  function extractShortRoom(location) {
    const s = String(location || '').trim();
    const m = /room\s*([a-z0-9-]+)/i.exec(s);
    if (m) return m[1];
    const flatMatch = /flat\s*([a-z0-9-]+)/i.exec(s);
    if (flatMatch) return flatMatch[1];
    const parts = s.split(',').map((p) => p.trim()).filter(Boolean);
    return parts.length > 0 ? parts[parts.length - 1].slice(0, 8) : '-';
  }

  async function api(url, opts = {}) {
    const res = await fetch(url, {
      headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
      ...opts,
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && !url.includes('/api/auth/login')) {
      showLogin();
      throw new Error('Session expired');
    }
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }

  function switchTab(target) {
    document.querySelectorAll('.tab-btn').forEach((b) => {
      const isActive = b.dataset.tab === target;
      b.classList.toggle('active', isActive);
      b.setAttribute('aria-current', isActive ? 'true' : 'false');
    });
    ['overview', 'residents', 'roster', 'staff', 'audit'].forEach((t) => {
      document.getElementById(`tab-${t}`).classList.toggle('hidden', t !== target);
    });
  }

  function showLogin() {
    loginView.classList.remove('hidden');
    consoleView.classList.add('hidden');
    logoutBtn.classList.add('hidden');
    pendingTopBtn.classList.add('hidden');
  }

  function showConsole(user) {
    loginView.classList.add('hidden');
    consoleView.classList.remove('hidden');
    rolePill.textContent = user.admin_label || 'Chief Warden';
    logoutBtn.classList.remove('hidden');
  }

  function updatePendingBadges(count) {
    const n = Number(count || 0);
    statPending.textContent = String(n);
    pendingTopCount.textContent = String(n);
    tabPendingBadge.textContent = String(n);
    pendingTopBtn.classList.toggle('hidden', n <= 0);
    tabPendingBadge.classList.toggle('hidden', n <= 0);
  }

  function outcomePillClass(tone) {
    if (tone === 'ok') return 'pill-ok';
    if (tone === 'warn') return 'pill-warn';
    if (tone === 'bad') return 'pill-bad';
    if (tone === 'info') return 'pill-info';
    return 'pill-role';
  }

  function buildCallFilterParams() {
    const params = new URLSearchParams();
    const ticketId = document.getElementById('calls-filter-ticket').value.trim();
    const purpose = document.getElementById('calls-filter-purpose').value;
    const role = document.getElementById('calls-filter-role').value;
    const outcome = document.getElementById('calls-filter-outcome').value;
    const from = document.getElementById('calls-filter-from').value;
    const to = document.getElementById('calls-filter-to').value;
    const search = document.getElementById('calls-filter-search').value.trim();
    if (ticketId) params.set('ticket_id', ticketId);
    if (purpose) params.set('purpose', purpose);
    if (role) params.set('role', role);
    if (outcome) params.set('outcome', outcome);
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    if (search) params.set('search', search);
    if (callsShowPhones.checked) params.set('show_phones', 'true');
    return params;
  }

  function buildAuditFilterParams() {
    const params = new URLSearchParams();
    const from = document.getElementById('audit-filter-from').value;
    const to = document.getElementById('audit-filter-to').value;
    const search = document.getElementById('audit-filter-search').value.trim();
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    if (search) params.set('search', search);
    return params;
  }

  function makeExpandableText(text, previewLen = 70) {
    const clean = String(text || '').trim();
    if (!clean) {
      const span = document.createElement('span');
      span.className = 'muted';
      span.textContent = '—';
      return span;
    }
    if (clean.length <= previewLen) {
      const div = document.createElement('div');
      div.className = 'msg-text';
      div.textContent = clean;
      return div;
    }
    const details = document.createElement('details');
    details.className = 'msg-details';
    const summary = document.createElement('summary');
    summary.textContent = `${clean.slice(0, previewLen)}…`;
    const full = document.createElement('div');
    full.className = 'msg-full';
    full.textContent = clean;
    details.appendChild(summary);
    details.appendChild(full);
    return details;
  }

  async function openTicketModal(ticketId) {
    try {
      const qs = callsShowPhones.checked ? '?show_phones=true' : '';
      const data = await api(`/api/admin/tickets/${ticketId}${qs}`);
      const t = data.ticket;
      tmTitle.textContent = `Ticket #${t.id} — ${t.category}`;

      tmMeta.textContent = '';
      const rows = [
        ['Status', t.status],
        ['Priority', t.priority],
        ['Location', `${t.location} (${t.zone})`],
        ['Resident', `${t.resident_name} (${callsShowPhones.checked ? t.resident_phone : `••••${String(t.resident_phone || '').replace(/\D/g, '').slice(-4)}`})`],
        ['Technician', t.technician_name ? `${t.technician_name} (${t.technician_category})` : 'Unassigned'],
        ['Description', t.description],
        ...(t.availability ? [['Resident availability', t.availability]] : []),
        ...(t.scheduled_for ? [['Scheduled visit', new Date(t.scheduled_for).toLocaleString()]] : []),
        ['Slot deadline (due)', t.due_at ? new Date(t.due_at).toLocaleString() : '-'],
        ['Reopens', String(t.reopen_count || 0)],
        ['Rating', t.rating ? `${t.rating}/5` : '-'],
      ];
      for (const [k, v] of rows) {
        const p = document.createElement('p');
        p.className = 'meta-line';
        const strong = document.createElement('strong');
        strong.textContent = `${k}: `;
        p.appendChild(strong);
        p.appendChild(document.createTextNode(String(v)));
        tmMeta.appendChild(p);
      }

      tmActivity.textContent = '';
      const items = data.activity || [];
      if (!items.length) {
        const li = document.createElement('li');
        li.textContent = 'No activity recorded yet.';
        tmActivity.appendChild(li);
      } else {
        for (const item of items) {
          const li = document.createElement('li');
          li.className = item.kind === 'call' ? 'activity-call' : 'activity-event';
          const top = document.createElement('div');
          top.className = 'activity-head';
          if (item.kind === 'call') {
            top.appendChild(makePill(`Call • ${item.title}`, 'pill-info'));
            top.appendChild(makePill(item.outcome_label || 'Unknown', outcomePillClass(item.outcome_tone)));
          } else {
            top.appendChild(makePill(item.title, 'pill-role'));
          }
          const time = document.createElement('span');
          time.className = 'timeline-time';
          time.textContent = new Date(item.created_at).toLocaleString();
          top.appendChild(time);
          li.appendChild(top);

          if (item.kind === 'call') {
            const toLine = document.createElement('div');
            toLine.className = 'timeline-note muted';
            const who = [item.recipient_role, item.recipient_name, item.phone].filter(Boolean).join(' • ');
            toLine.textContent = `${item.direction === 'inbound' ? 'From' : 'To'}: ${who || '—'}${item.trigger ? ` (trigger: ${item.trigger})` : ''}`;
            li.appendChild(toLine);
            if (item.message_text) {
              li.appendChild(makeExpandableText(item.message_text, 110));
            }
          } else if (item.detail) {
            const note = document.createElement('div');
            note.className = 'timeline-note';
            note.textContent = item.detail;
            li.appendChild(note);
          }
          tmActivity.appendChild(li);
        }
      }

      ticketModal.classList.remove('hidden');
    } catch (err) {
      showAlert(globalAlert, 'error', err.message);
    }
  }

  async function loadDashboard() {
    const data = await api('/api/admin/dashboard');
    const ov = data.overview || {};
    statOpen.textContent = String(ov.open || 0);
    statLate.textContent = String(ov.late || 0);
    statEscalated.textContent = String(ov.escalated || 0);
    statFixed.textContent = String(ov.fixed || 0);
    updatePendingBadges(ov.pending_approvals || 0);

    escalatedList.textContent = '';
    const esc = data.escalated_tickets || [];
    if (!esc.length) {
      const p = document.createElement('p');
      p.textContent = 'No escalated tickets right now.';
      escalatedList.appendChild(p);
    } else {
      for (const t of esc) {
        const div = document.createElement('div');
        div.className = 'alert alert-error alert-item';
        const title = document.createElement('strong');
        title.textContent = `#${t.id} (${t.priority}) — ${t.location}`;
        div.appendChild(title);
        div.appendChild(document.createElement('br'));
        const desc = document.createElement('span');
        desc.textContent = `${t.category}: ${t.description}`;
        div.appendChild(desc);
        div.addEventListener('click', () => openTicketModal(t.id));
        escalatedList.appendChild(div);
      }
    }

    repeatList.textContent = '';
    const reps = data.repeat_faults || [];
    if (!reps.length) {
      const p = document.createElement('p');
      p.textContent = 'No repeat-fault zones detected.';
      repeatList.appendChild(p);
    } else {
      for (const r of reps) {
        const div = document.createElement('div');
        div.className = 'alert alert-warn';
        const title = document.createElement('strong');
        title.textContent = `${r.zone} — ${r.category}`;
        div.appendChild(title);
        div.appendChild(document.createElement('br'));
        const desc = document.createElement('span');
        desc.textContent = `Repeat fault: ${r.ticket_count} ${r.category} tickets within ${data.window_days || 30} days.`;
        div.appendChild(desc);
        repeatList.appendChild(div);
      }
    }
  }

  async function loadTickets() {
    const params = new URLSearchParams();
    const st = document.getElementById('ticket-filter-status').value;
    const pr = document.getElementById('ticket-filter-priority').value;
    const cat = document.getElementById('ticket-filter-category').value;
    const q = document.getElementById('ticket-filter-search').value.trim();
    if (st) params.set('status', st);
    if (pr) params.set('priority', pr);
    if (cat) params.set('category', cat);
    if (q) params.set('search', q);

    const { tickets } = await api(`/api/admin/tickets?${params.toString()}`);
    ticketsSlips.textContent = '';

    if (!tickets.length) {
      const p = document.createElement('p');
      p.textContent = 'No tickets match your current filters. Try clicking Reset to see all tickets.';
      ticketsSlips.appendChild(p);
      return tickets;
    }

    const nowMs = Date.now();
    for (const t of tickets) {
      const article = document.createElement('article');
      article.className = 'slip';

      // Saffron stub
      const stub = document.createElement('div');
      stub.className = 'stub';
      stub.appendChild(document.createTextNode('Room'));
      const roomStrong = document.createElement('strong');
      roomStrong.textContent = extractShortRoom(t.location);
      stub.appendChild(roomStrong);
      stub.appendChild(document.createTextNode(`#${t.id}`));
      article.appendChild(stub);

      // Ticket body
      const body = document.createElement('div');
      body.className = 'slip-body';

      const h3 = document.createElement('h3');
      h3.textContent = t.description || `${t.category} complaint`;
      body.appendChild(h3);

      const meta = document.createElement('div');
      meta.className = 'slip-meta';
      meta.appendChild(makePill(t.status, statusPillClass(t.status)));
      meta.appendChild(makePill(t.priority, priorityPillClass(t.priority)));
      meta.appendChild(makePill(t.category));
      body.appendChild(meta);

      const info = document.createElement('p');
      info.appendChild(document.createTextNode(`${t.location} • Tech: ${t.technician_name || 'Unassigned'}`));
      if (t.scheduled_for) {
        info.appendChild(document.createElement('br'));
        info.appendChild(document.createTextNode(`Scheduled: ${new Date(t.scheduled_for).toLocaleString()}`));
      }
      body.appendChild(info);

      const targetDate = t.scheduled_for ? new Date(t.scheduled_for) : (t.due_at ? new Date(t.due_at) : null);
      const isLate = targetDate && targetDate.getTime() < nowMs && !['resolved', 'closed'].includes(t.status);
      if (t.status === 'escalated' || isLate) {
        const statusLine = document.createElement('div');
        statusLine.className = 'late mb-sm';
        statusLine.textContent = `${t.status === 'escalated' ? 'Escalated' : 'Late'}, due ${targetDate ? targetDate.toLocaleString() : '-'}`;
        body.appendChild(statusLine);
      } else if (t.status === 'closed' || t.status === 'resolved') {
        const okLine = document.createElement('div');
        okLine.className = 'ok mb-sm';
        okLine.textContent = t.rating ? `${t.status}, rated ${t.rating}/5` : t.status;
        body.appendChild(okLine);
      }

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn-sm';
      btn.textContent = 'View timeline';
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        openTicketModal(t.id);
      });
      body.appendChild(btn);

      article.appendChild(body);
      article.addEventListener('click', () => openTicketModal(t.id));
      ticketsSlips.appendChild(article);
    }
    return tickets;
  }

  function openEditModal(resident) {
    document.getElementById('edit-id').value = String(resident.id);
    document.getElementById('edit-name').value = resident.name;
    document.getElementById('edit-email').value = resident.email || '';
    document.getElementById('edit-identifier').value = resident.identifier;
    document.getElementById('edit-block').value = resident.block_or_building;
    document.getElementById('edit-room').value = resident.room_or_flat;
    document.getElementById('edit-confirm-call').checked = false;
    editModal.classList.remove('hidden');
  }

  async function loadResidents() {
    const params = new URLSearchParams();
    const status = document.getElementById('filter-status').value;
    const roster = document.getElementById('filter-roster').value;
    const block = document.getElementById('filter-block').value.trim();
    const search = document.getElementById('filter-search').value.trim();
    if (status) params.set('status', status);
    if (roster) params.set('roster_match', roster);
    if (block) params.set('block', block);
    if (search) params.set('search', search);

    const { residents } = await api(`/api/admin/residents?${params.toString()}`);
    residentsTbody.textContent = '';

    if (!residents.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 5;
      td.className = 'muted';
      td.textContent = 'No matching residents found.';
      tr.appendChild(td);
      residentsTbody.appendChild(tr);
      return;
    }

    for (const r of residents) {
      const tr = document.createElement('tr');

      const nameTd = document.createElement('td');
      const nameEl = document.createElement('strong');
      nameEl.textContent = r.name;
      nameTd.appendChild(nameEl);
      nameTd.appendChild(document.createElement('br'));
      const phoneSpan = document.createElement('span');
      phoneSpan.className = 'muted';
      phoneSpan.textContent = r.phone;
      nameTd.appendChild(phoneSpan);
      if (r.email) {
        const emailSpan = document.createElement('span');
        emailSpan.className = 'muted small-block';
        emailSpan.textContent = r.email;
        nameTd.appendChild(emailSpan);
      }
      tr.appendChild(nameTd);

      const locTd = document.createElement('td');
      locTd.textContent = `${r.identifier} • ${r.block_or_building}, ${r.room_or_flat}`;
      const propSmall = document.createElement('span');
      propSmall.className = 'muted small-block';
      propSmall.textContent = `${r.property_name} (${r.zone})`;
      locTd.appendChild(propSmall);
      tr.appendChild(locTd);

      tr.appendChild(
        makeCell(
          r.roster_match ? 'Verified against college data' : 'Manual check needed',
          r.roster_match ? 'ok' : 'warn'
        )
      );

      const statusTd = document.createElement('td');
      const statusCls =
        r.status === 'approved' ? 'pill-ok' :
        r.status === 'pending' ? 'pill-warn' :
        r.status === 'rejected' ? 'pill-warn' : 'pill-bad';
      statusTd.appendChild(makePill(r.status, statusCls));
      if (r.kipps_stage) {
        statusTd.appendChild(document.createTextNode(' '));
        statusTd.appendChild(makePill(`Stage: ${r.kipps_stage}`, 'pill-role'));
      }
      if ((r.kipps_tags || []).length) {
        const tagWrap = document.createElement('div');
        tagWrap.className = 'tag-list';
        for (const tag of r.kipps_tags) {
          tagWrap.appendChild(makePill(tag));
        }
        statusTd.appendChild(tagWrap);
      }
      if (r.rejection_reason) {
        const rSmall = document.createElement('span');
        rSmall.className = 'warn small-block';
        rSmall.textContent = r.rejection_reason;
        statusTd.appendChild(rSmall);
      }
      tr.appendChild(statusTd);

      const actTd = document.createElement('td');
      const grp = document.createElement('div');
      grp.className = 'actions-group';

      if (r.status !== 'approved') {
        const approveBtn = document.createElement('button');
        approveBtn.type = 'button';
        approveBtn.className = 'go btn-sm';
        approveBtn.textContent = 'Approve';
        approveBtn.addEventListener('click', async () => {
          await withBusy(approveBtn, 'Approving…', async () => {
            try {
              const res = await api(`/api/admin/residents/${r.id}/approve`, { method: 'POST', body: '{}' });
              showAlert(globalAlert, 'success', `${res.name} is now approved and can call FixMate.`);
              await Promise.all([loadDashboard(), loadResidents(), loadAuditAndCalls()]);
            } catch (err) {
              showAlert(globalAlert, 'error', friendlyError(err, 'Please refresh and try approving again.'));
            }
          });
        });
        grp.appendChild(approveBtn);

        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'btn-sm';
        editBtn.textContent = 'Edit';
        editBtn.addEventListener('click', () => openEditModal(r));
        grp.appendChild(editBtn);
      }

      if (r.status !== 'rejected') {
        const rejectBtn = document.createElement('button');
        rejectBtn.type = 'button';
        rejectBtn.className = 'btn-sm';
        rejectBtn.textContent = 'Reject';
        rejectBtn.addEventListener('click', () => {
          openActionModal({
            title: `Reject ${r.name}?`,
            description: 'They will not be able to raise complaints until approved. Add a short reason for the record.',
            confirmLabel: 'Reject resident',
            askReason: true,
            defaultReason: 'Details could not be verified',
            onConfirm: async (reason) => {
              await api(`/api/admin/residents/${r.id}/reject`, {
                method: 'POST',
                body: JSON.stringify({ reason }),
              });
              showAlert(globalAlert, 'warn', `Rejected ${r.name}. You can approve them later if their details are verified.`);
              await Promise.all([loadDashboard(), loadResidents(), loadAuditAndCalls()]);
            },
          });
        });
        grp.appendChild(rejectBtn);
      }

      if (r.status !== 'blocked') {
        const blockBtn = document.createElement('button');
        blockBtn.type = 'button';
        blockBtn.className = 'btn-sm btn-danger';
        blockBtn.textContent = 'Block';
        blockBtn.addEventListener('click', () => {
          openActionModal({
            title: `Block ${r.name}?`,
            description: 'This stops their phone number from using the FixMate phone agent. Add a short reason for the record.',
            confirmLabel: 'Block resident',
            danger: true,
            askReason: true,
            defaultReason: 'Policy violation',
            onConfirm: async (reason) => {
              await api(`/api/admin/residents/${r.id}/block`, {
                method: 'POST',
                body: JSON.stringify({ reason }),
              });
              showAlert(globalAlert, 'warn', `Blocked ${r.name}. Their number can no longer raise complaints.`);
              await Promise.all([loadDashboard(), loadResidents(), loadAuditAndCalls()]);
            },
          });
        });
        grp.appendChild(blockBtn);
      }

      actTd.appendChild(grp);
      tr.appendChild(actTd);
      residentsTbody.appendChild(tr);
    }
  }

  async function loadProperties() {
    const { properties } = await api('/api/admin/properties');
    csvProperty.textContent = '';
    propertiesSettings.textContent = '';
    for (const p of properties) {
      const opt = document.createElement('option');
      opt.value = String(p.id);
      opt.textContent = `${p.name} (${p.type})`;
      csvProperty.appendChild(opt);

      const row = document.createElement('div');
      row.className = 'row mb-sm';
      const label = document.createElement('strong');
      label.textContent = `${p.name} (${p.admin_label}): `;
      const input = document.createElement('input');
      input.type = 'tel';
      input.value = p.admin_phone;
      input.setAttribute('aria-label', `${p.admin_label} phone for ${p.name}`);
      const saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = 'btn-sm';
      saveBtn.textContent = 'Update phone';
      saveBtn.addEventListener('click', async () => {
        await withBusy(saveBtn, 'Saving…', async () => {
          try {
            await api(`/api/admin/properties/${p.id}`, {
              method: 'PATCH',
              body: JSON.stringify({ admin_phone: input.value.trim() }),
            });
            showAlert(globalAlert, 'success', `Saved new escalation phone for ${p.name}.`);
            await loadAuditAndCalls();
          } catch (err) {
            showAlert(globalAlert, 'error', friendlyError(err, 'Enter a valid 10-digit Indian mobile number and try again.'));
          }
        });
      });
      row.appendChild(label);
      row.appendChild(input);
      row.appendChild(saveBtn);
      propertiesSettings.appendChild(row);
    }
  }

  async function loadStaff() {
    const { staff } = await api('/api/admin/staff');
    staffTbody.textContent = '';
    for (const s of staff) {
      const tr = document.createElement('tr');
      tr.appendChild(makeCell(s.name));
      tr.appendChild(makeCell(makePill(s.category, 'pill-role')));
      tr.appendChild(makeCell(s.phone));
      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = s.active ? 'go btn-sm' : 'btn-sm';
      toggleBtn.textContent = s.active ? 'Active' : 'Inactive';
      toggleBtn.addEventListener('click', async () => {
        await withBusy(toggleBtn, 'Saving…', async () => {
          try {
            await api(`/api/admin/staff/${s.id}`, {
              method: 'PATCH',
              body: JSON.stringify({ active: !s.active }),
            });
            showAlert(globalAlert, 'success', `${s.name} is now marked ${!s.active ? 'active' : 'inactive'}.`);
            await Promise.all([loadStaff(), loadAuditAndCalls()]);
          } catch (err) {
            showAlert(globalAlert, 'error', friendlyError(err));
          }
        });
      });
      tr.appendChild(makeCell(toggleBtn));
      staffTbody.appendChild(tr);
    }
  }

  async function loadCallLogs() {
    const params = buildCallFilterParams();
    const callData = await api(`/api/admin/call-logs?${params.toString()}`);
    callsTbody.textContent = '';

    const logs = callData.call_logs || [];
    if (!logs.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 7;
      td.className = 'muted';
      td.textContent = 'No call logs match the current filters.';
      tr.appendChild(td);
      callsTbody.appendChild(tr);
      return;
    }

    for (const c of logs) {
      const tr = document.createElement('tr');
      if (c.ticket_id) {
        tr.className = 'clickable-row';
        tr.addEventListener('click', (e) => {
          if (e.target.closest('details, summary, a, button')) return;
          openTicketModal(c.ticket_id);
        });
      }

      // Time
      const timeTd = document.createElement('td');
      timeTd.textContent = new Date(c.created_at).toLocaleString();
      if (c.trigger) {
        const trg = document.createElement('span');
        trg.className = 'muted small-block';
        trg.textContent = `Trigger: ${c.trigger}`;
        timeTd.appendChild(trg);
      }
      tr.appendChild(timeTd);

      // Purpose
      const purposeTd = document.createElement('td');
      purposeTd.textContent = c.purpose_label || '—';
      if (c.direction === 'inbound') {
        const dir = document.createElement('span');
        dir.className = 'muted small-block';
        dir.textContent = 'Inbound';
        purposeTd.appendChild(dir);
      }
      tr.appendChild(purposeTd);

      // To (role + name + masked/full phone)
      const toTd = document.createElement('td');
      if (c.recipient_name || c.recipient_role) {
        const top = document.createElement('strong');
        top.textContent = c.recipient_name || c.recipient_role;
        toTd.appendChild(top);
        if (c.recipient_role) {
          const roleSpan = document.createElement('span');
          roleSpan.className = 'muted small-block';
          roleSpan.textContent = c.recipient_role === 'admin' ? 'Chief Warden' : c.recipient_role;
          toTd.appendChild(roleSpan);
        }
      }
      const phoneSpan = document.createElement('span');
      phoneSpan.className = 'muted small-block mono';
      phoneSpan.textContent = c.phone || '—';
      toTd.appendChild(phoneSpan);
      tr.appendChild(toTd);

      // About (ticket link, category, location, resident name)
      const aboutTd = document.createElement('td');
      if (c.ticket_id) {
        const link = document.createElement('button');
        link.type = 'button';
        link.className = 'link-btn';
        link.textContent = `Ticket #${c.ticket_id}`;
        link.addEventListener('click', (e) => {
          e.stopPropagation();
          openTicketModal(c.ticket_id);
        });
        aboutTd.appendChild(link);
      }
      if (c.category) {
        aboutTd.appendChild(document.createTextNode(' '));
        aboutTd.appendChild(makePill(c.category));
      }
      if (c.location) {
        const loc = document.createElement('span');
        loc.className = 'muted small-block';
        loc.textContent = c.location;
        aboutTd.appendChild(loc);
      }
      if (c.resident_name) {
        const rn = document.createElement('span');
        rn.className = 'muted small-block';
        rn.textContent = `Resident: ${c.resident_name}`;
        aboutTd.appendChild(rn);
      }
      if (!c.ticket_id && !c.category && !c.location && !c.resident_name) {
        aboutTd.textContent = '—';
      }
      tr.appendChild(aboutTd);

      // Complaint snapshot
      const compTd = document.createElement('td');
      compTd.textContent = c.complaint_snapshot || '—';
      tr.appendChild(compTd);

      // What was said (expandable)
      const msgTd = document.createElement('td');
      msgTd.appendChild(makeExpandableText(c.message_text, 64));
      tr.appendChild(msgTd);

      // Result (plain label + colour pill)
      tr.appendChild(makeCell(makePill(c.outcome_label || 'Unknown', outcomePillClass(c.outcome_tone))));
      callsTbody.appendChild(tr);
    }
  }

  async function loadAuditLogs() {
    const params = buildAuditFilterParams();
    const auditData = await api(`/api/admin/audit-log?${params.toString()}`);
    auditTbody.textContent = '';

    const logs = auditData.logs || [];
    if (!logs.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 4;
      td.className = 'muted';
      td.textContent = 'No audit entries match the current filters.';
      tr.appendChild(td);
      auditTbody.appendChild(tr);
      return;
    }

    for (const l of logs) {
      const tr = document.createElement('tr');
      tr.appendChild(makeCell(new Date(l.created_at).toLocaleString()));

      const actorTd = document.createElement('td');
      const nameEl = document.createElement('strong');
      nameEl.textContent = l.actor_name || 'System';
      actorTd.appendChild(nameEl);
      if (l.actor_role) {
        const rEl = document.createElement('span');
        rEl.className = 'muted small-block';
        rEl.textContent = l.actor_role;
        actorTd.appendChild(rEl);
      }
      tr.appendChild(actorTd);

      tr.appendChild(makeCell(l.sentence || l.action || ''));

      const targetTd = document.createElement('td');
      if (l.target_link && l.target_link.type === 'ticket') {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'link-btn';
        btn.textContent = l.target_link.label;
        btn.addEventListener('click', () => openTicketModal(l.target_link.id));
        targetTd.appendChild(btn);
      } else if (l.target_link && l.target_link.type === 'resident') {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'link-btn';
        btn.textContent = l.target_link.label;
        btn.addEventListener('click', () => {
          document.getElementById('filter-status').value = '';
          document.getElementById('filter-search').value = '';
          switchTab('residents');
          loadResidents().catch(() => {});
        });
        targetTd.appendChild(btn);
      } else if (l.target_link) {
        targetTd.textContent = l.target_link.label;
      } else {
        targetTd.textContent = l.target || '—';
      }
      tr.appendChild(targetTd);
      auditTbody.appendChild(tr);
    }
  }

  async function loadAuditAndCalls() {
    await Promise.all([loadAuditLogs(), loadCallLogs()]);
  }

  async function loadAll() {
    await Promise.all([loadDashboard(), loadTickets(), loadResidents(), loadProperties(), loadStaff(), loadAuditAndCalls()]);
  }

  // Navigation & Tabs
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      switchTab(btn.dataset.tab);
      if (btn.dataset.tab === 'audit') loadAuditAndCalls().catch(() => {});
      if (btn.dataset.tab === 'residents') loadResidents().catch(() => {});
    });
  });
  pendingTopBtn.addEventListener('click', () => {
    document.getElementById('filter-status').value = 'pending';
    switchTab('residents');
    loadResidents().catch(() => {});
  });

  // Login / Logout
  loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    hideAlert(loginAlert);
    const submitBtn = loginForm.querySelector('button[type="submit"]');
    await withBusy(submitBtn, 'Signing in…', async () => {
      try {
        const { user } = await api('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({
            identifier: document.getElementById('login-identifier').value.trim(),
            password: document.getElementById('login-password').value,
          }),
        });
        showConsole(user);
        await loadAll();
        showAlert(globalAlert, 'success', 'Signed in. Everything is up to date.');
      } catch (err) {
        showAlert(loginAlert, 'error', friendlyError(err, 'Check your phone/email and password and try again.'));
      }
    });
  });

  logoutBtn.addEventListener('click', async () => {
    await withBusy(logoutBtn, 'Signing out…', async () => {
      await api('/api/auth/logout', { method: 'POST', body: '{}' }).catch(() => {});
      showLogin();
    });
  });

  // Tickets actions
  const refreshBtn = document.getElementById('refresh-dashboard-btn');
  const runSchedulerBtn = document.getElementById('run-scheduler-btn');
  const applyTicketFiltersBtn = document.getElementById('apply-ticket-filters-btn');
  const ticketResetBtn = document.getElementById('ticket-filter-reset');
  const applyResFiltersBtn = document.getElementById('apply-filters-btn');
  const resResetBtn = document.getElementById('resident-filter-reset');

  async function applyTicketFilters() {
    await withBusy(applyTicketFiltersBtn, 'Filtering…', async () => {
      try {
        const list = await loadTickets();
        const count = Array.isArray(list) ? list.length : 0;
        showAlert(globalAlert, 'info', count === 1 ? 'Showing 1 matching ticket.' : `Showing ${count} matching tickets.`);
      } catch (err) {
        showAlert(globalAlert, 'error', friendlyError(err, 'Could not filter tickets. Please click Refresh.'));
      }
    });
  }

  refreshBtn.addEventListener('click', async () => {
    await withBusy(refreshBtn, 'Refreshing…', async () => {
      try {
        await loadAll();
        showAlert(globalAlert, 'success', 'Refreshed. All tickets, residents, and logs are up to date.');
      } catch (err) {
        showAlert(globalAlert, 'error', friendlyError(err, 'Please check your connection and try Refresh again.'));
      }
    });
  });

  runSchedulerBtn.addEventListener('click', async () => {
    await withBusy(runSchedulerBtn, 'Checking…', async () => {
      try {
        const res = await api('/api/admin/scheduler/run', { method: 'POST', body: '{}' });
        showAlert(globalAlert, 'info', formatSchedulerSummary(res));
        await loadAll();
      } catch (err) {
        showAlert(globalAlert, 'error', friendlyError(err, 'Could not run the follow-up check. Please try again.'));
      }
    });
  });

  ticketFilterForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    await applyTicketFilters();
  });
  ['ticket-filter-status', 'ticket-filter-priority', 'ticket-filter-category'].forEach((id) => {
    document.getElementById(id).addEventListener('change', () => {
      applyTicketFilters();
    });
  });
  ticketResetBtn.addEventListener('click', async () => {
    ticketFilterForm.reset();
    await applyTicketFilters();
  });
  document.getElementById('ticket-filter-search').addEventListener('input', (e) => {
    const q = e.target.value.trim().toLowerCase();
    ticketsSlips.querySelectorAll('.slip').forEach((card) => {
      card.hidden = Boolean(q && !card.textContent.toLowerCase().includes(q));
    });
  });

  async function applyResidentFilters() {
    await withBusy(applyResFiltersBtn, 'Filtering…', async () => {
      try {
        await loadResidents();
        showAlert(globalAlert, 'info', 'Resident list updated.');
      } catch (err) {
        showAlert(globalAlert, 'error', friendlyError(err, 'Could not load residents. Please click Refresh.'));
      }
    });
  }
  residentFilterForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    await applyResidentFilters();
  });
  ['filter-status', 'filter-roster'].forEach((id) => {
    document.getElementById(id).addEventListener('change', () => {
      applyResidentFilters();
    });
  });
  resResetBtn.addEventListener('click', async () => {
    residentFilterForm.reset();
    await applyResidentFilters();
  });
  document.getElementById('tm-close-btn').addEventListener('click', () => ticketModal.classList.add('hidden'));

  // Call & Audit log filters, masking toggle & CSV export
  callsShowPhones.addEventListener('change', () => {
    loadCallLogs().catch((err) => showAlert(globalAlert, 'error', friendlyError(err)));
  });
  callsFilterForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = callsFilterForm.querySelector('button[type="submit"]');
    await withBusy(btn, 'Filtering…', async () => {
      try {
        await loadCallLogs();
        showAlert(globalAlert, 'info', 'Call log updated.');
      } catch (err) {
        showAlert(globalAlert, 'error', friendlyError(err));
      }
    });
  });
  document.getElementById('calls-filter-reset').addEventListener('click', () => {
    callsFilterForm.reset();
    loadCallLogs()
      .then(() => showAlert(globalAlert, 'info', 'Call log filters cleared.'))
      .catch((err) => showAlert(globalAlert, 'error', friendlyError(err)));
  });
  document.getElementById('calls-export-btn').addEventListener('click', () => {
    const params = buildCallFilterParams();
    showAlert(globalAlert, 'info', 'Downloading call logs spreadsheet…');
    window.location.href = `/api/admin/call-logs/export?${params.toString()}`;
  });
  auditFilterForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = auditFilterForm.querySelector('button[type="submit"]');
    await withBusy(btn, 'Filtering…', async () => {
      try {
        await loadAuditLogs();
        showAlert(globalAlert, 'info', 'Activity log updated.');
      } catch (err) {
        showAlert(globalAlert, 'error', friendlyError(err));
      }
    });
  });
  document.getElementById('audit-filter-reset').addEventListener('click', () => {
    auditFilterForm.reset();
    loadAuditLogs()
      .then(() => showAlert(globalAlert, 'info', 'Activity log filters cleared.'))
      .catch((err) => showAlert(globalAlert, 'error', friendlyError(err)));
  });
  document.getElementById('audit-export-btn').addEventListener('click', () => {
    const params = buildAuditFilterParams();
    showAlert(globalAlert, 'info', 'Downloading activity log spreadsheet…');
    window.location.href = `/api/admin/audit-log/export?${params.toString()}`;
  });

  const bulkApproveBtn = document.getElementById('bulk-approve-btn');
  bulkApproveBtn.addEventListener('click', () => {
    openActionModal({
      title: 'Approve all verified residents?',
      description: 'Every waiting resident whose ID matches official records will be approved and synced to Kipps Contacts.',
      confirmLabel: 'Approve all',
      onConfirm: async () => {
        await withBusy(bulkApproveBtn, 'Approving…', async () => {
          const res = await api('/api/admin/residents/bulk-approve', { method: 'POST', body: '{}' });
          showAlert(
            globalAlert,
            'success',
            res.approved_count === 0
              ? 'No waiting residents matched official records.'
              : `Approved ${res.approved_count} verified resident${res.approved_count === 1 ? '' : 's'}.`
          );
          await Promise.all([loadDashboard(), loadResidents(), loadAuditAndCalls()]);
        });
      },
    });
  });

  // Edit & Approve modal
  document.getElementById('edit-cancel-btn').addEventListener('click', () => editModal.classList.add('hidden'));
  editForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = Number(document.getElementById('edit-id').value);
    const submitBtn = editForm.querySelector('button[type="submit"]');
    await withBusy(submitBtn, 'Saving…', async () => {
      try {
        const res = await api(`/api/admin/residents/${id}/approve`, {
          method: 'POST',
          body: JSON.stringify({
            updates: {
              name: document.getElementById('edit-name').value.trim(),
              email: document.getElementById('edit-email').value.trim(),
              identifier: document.getElementById('edit-identifier').value.trim(),
              block_or_building: document.getElementById('edit-block').value.trim(),
              room_or_flat: document.getElementById('edit-room').value.trim(),
            },
            send_confirmation: document.getElementById('edit-confirm-call').checked,
          }),
        });
        editModal.classList.add('hidden');
        showAlert(globalAlert, 'success', `Saved and approved ${res.name}. They can now call FixMate.`);
        await Promise.all([loadDashboard(), loadResidents(), loadAuditAndCalls()]);
      } catch (err) {
        showAlert(globalAlert, 'error', friendlyError(err, 'Check the fields and try saving again.'));
      }
    });
  });

  // CSV Import
  document.getElementById('csv-import-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    hideAlert(csvResult);
    const fileInput = document.getElementById('csv-file');
    let csv = document.getElementById('csv-text').value;
    if (fileInput.files && fileInput.files[0]) {
      const f = fileInput.files[0];
      if (f.size > 2 * 1024 * 1024) {
        showAlert(csvResult, 'error', 'This file is larger than 2 MB. Split it into smaller files and try again.');
        return;
      }
      csv = await f.text();
    }
    const submitBtn = e.target.querySelector('button[type="submit"]');
    await withBusy(submitBtn, 'Importing…', async () => {
      try {
        const s = await api('/api/admin/roster/import', {
          method: 'POST',
          body: JSON.stringify({ property_id: Number(csvProperty.value), csv }),
        });
        const dropped = s.guardian_columns_dropped?.length
          ? ` Parent/guardian phone numbers were removed and kept only as protected hashes (${s.guardian_hashes_stored}).`
          : '';
        showAlert(
          csvResult,
          'success',
          `Done: read ${s.total_rows} rows — ${s.inserted} added, ${s.updated} updated, ${s.skipped} skipped.${dropped}`
        );
        await loadAuditAndCalls();
      } catch (err) {
        showAlert(csvResult, 'error', friendlyError(err, 'Check that the first row has id, name, block, and room columns, then try again.'));
      }
    });
  });

  // Add Technician
  document.getElementById('staff-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const submitBtn = e.target.querySelector('button[type="submit"]');
    await withBusy(submitBtn, 'Adding…', async () => {
      try {
        const name = document.getElementById('staff-name').value.trim();
        await api('/api/admin/staff', {
          method: 'POST',
          body: JSON.stringify({
            name,
            phone: document.getElementById('staff-phone').value.trim(),
            category: document.getElementById('staff-category').value,
            property_id: Number(csvProperty.value || 1),
          }),
        });
        document.getElementById('staff-form').reset();
        showAlert(globalAlert, 'success', `Added technician ${name}.`);
        await Promise.all([loadStaff(), loadAuditAndCalls()]);
      } catch (err) {
        showAlert(globalAlert, 'error', friendlyError(err, 'Enter a name, valid mobile number, and work type, then try again.'));
      }
    });
  });

  // Check existing session
  api('/api/auth/me')
    .then(({ user }) => {
      showConsole(user);
      return loadAll();
    })
    .catch(() => showLogin());
})();

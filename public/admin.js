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
  const tmTimeline = document.getElementById('tm-timeline');
  const tmCalls = document.getElementById('tm-calls');

  const editModal = document.getElementById('edit-modal');
  const editForm = document.getElementById('edit-approve-form');

  function showAlert(el, type, msg) {
    el.className = `alert alert-${type}`;
    el.textContent = msg;
  }

  function hideAlert(el) {
    el.className = 'alert hidden';
    el.textContent = '';
  }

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

  async function openTicketModal(ticketId) {
    try {
      const data = await api(`/api/admin/tickets/${ticketId}`);
      const t = data.ticket;
      tmTitle.textContent = `Ticket #${t.id} — ${t.category}`;

      tmMeta.textContent = '';
      const rows = [
        ['Status', t.status],
        ['Priority', t.priority],
        ['Location', `${t.location} (${t.zone})`],
        ['Resident', `${t.resident_name} (${t.resident_phone})`],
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

      tmTimeline.textContent = '';
      if (!(data.events || []).length) {
        const li = document.createElement('li');
        li.textContent = 'No events recorded yet.';
        tmTimeline.appendChild(li);
      } else {
        for (const ev of data.events) {
          const li = document.createElement('li');
          const top = document.createElement('div');
          top.appendChild(makePill(ev.event_type, 'pill-role'));
          const time = document.createElement('span');
          time.className = 'timeline-time';
          time.textContent = new Date(ev.created_at).toLocaleString();
          top.appendChild(time);
          li.appendChild(top);
          if (ev.note) {
            const note = document.createElement('div');
            note.className = 'timeline-note';
            note.textContent = ev.note;
            li.appendChild(note);
          }
          tmTimeline.appendChild(li);
        }
      }

      tmCalls.textContent = '';
      if (!(data.call_logs || []).length) {
        const p = document.createElement('p');
        p.textContent = 'No call logs for this ticket.';
        tmCalls.appendChild(p);
      } else {
        for (const c of data.call_logs) {
          const p = document.createElement('p');
          p.className = 'meta-line';
          p.textContent = `${new Date(c.created_at).toLocaleString()} • ${c.direction} • ${c.phone} • ${c.outcome || '-'}`;
          tmCalls.appendChild(p);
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
      p.textContent = 'No tickets found.';
      ticketsSlips.appendChild(p);
      return;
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
          try {
            const res = await api(`/api/admin/residents/${r.id}/approve`, { method: 'POST', body: '{}' });
            showAlert(globalAlert, 'success', `Approved ${res.name} (Kipps: ${res.kipps_sync_status}).`);
            await Promise.all([loadDashboard(), loadResidents()]);
          } catch (err) {
            showAlert(globalAlert, 'error', err.message);
          }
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
        rejectBtn.addEventListener('click', async () => {
          const reason = window.prompt('Reason for rejection:', 'Details could not be verified');
          if (reason === null) return;
          try {
            await api(`/api/admin/residents/${r.id}/reject`, {
              method: 'POST',
              body: JSON.stringify({ reason }),
            });
            showAlert(globalAlert, 'warn', `Rejected ${r.name}.`);
            await Promise.all([loadDashboard(), loadResidents()]);
          } catch (err) {
            showAlert(globalAlert, 'error', err.message);
          }
        });
        grp.appendChild(rejectBtn);
      }

      if (r.status !== 'blocked') {
        const blockBtn = document.createElement('button');
        blockBtn.type = 'button';
        blockBtn.className = 'btn-sm btn-danger';
        blockBtn.textContent = 'Block';
        blockBtn.addEventListener('click', async () => {
          const reason = window.prompt('Reason for blocking:', 'Policy violation');
          if (reason === null) return;
          try {
            await api(`/api/admin/residents/${r.id}/block`, {
              method: 'POST',
              body: JSON.stringify({ reason }),
            });
            showAlert(globalAlert, 'error', `Blocked ${r.name}.`);
            await Promise.all([loadDashboard(), loadResidents()]);
          } catch (err) {
            showAlert(globalAlert, 'error', err.message);
          }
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
        try {
          await api(`/api/admin/properties/${p.id}`, {
            method: 'PATCH',
            body: JSON.stringify({ admin_phone: input.value.trim() }),
          });
          showAlert(globalAlert, 'success', `Updated escalation phone for ${p.name}.`);
        } catch (err) {
          showAlert(globalAlert, 'error', err.message);
        }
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
        try {
          await api(`/api/admin/staff/${s.id}`, {
            method: 'PATCH',
            body: JSON.stringify({ active: !s.active }),
          });
          await loadStaff();
        } catch (err) {
          showAlert(globalAlert, 'error', err.message);
        }
      });
      tr.appendChild(makeCell(toggleBtn));
      staffTbody.appendChild(tr);
    }
  }

  async function loadAuditAndCalls() {
    const [auditData, callData] = await Promise.all([
      api('/api/admin/audit-log'),
      api('/api/admin/call-logs'),
    ]);
    auditTbody.textContent = '';
    for (const l of auditData.logs || []) {
      const tr = document.createElement('tr');
      tr.appendChild(makeCell(new Date(l.created_at).toLocaleString()));
      tr.appendChild(makeCell(l.actor_name || `User #${l.actor_id || '-'}`));
      tr.appendChild(makeCell(makePill(l.action)));
      tr.appendChild(makeCell(l.target || ''));
      auditTbody.appendChild(tr);
    }
    callsTbody.textContent = '';
    for (const c of callData.call_logs || []) {
      const tr = document.createElement('tr');
      tr.appendChild(makeCell(new Date(c.created_at).toLocaleString()));
      tr.appendChild(makeCell(c.ticket_id ? `#${c.ticket_id}` : '-'));
      tr.appendChild(makeCell(c.direction));
      tr.appendChild(makeCell(c.phone));
      tr.appendChild(makeCell(c.kipps_call_id || '-'));
      tr.appendChild(makeCell(makePill(c.outcome || 'unknown', 'pill-role')));
      callsTbody.appendChild(tr);
    }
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
    } catch (err) {
      showAlert(loginAlert, 'error', err.message);
    }
  });

  logoutBtn.addEventListener('click', async () => {
    await api('/api/auth/logout', { method: 'POST', body: '{}' }).catch(() => {});
    showLogin();
  });

  // Tickets actions
  document.getElementById('refresh-dashboard-btn').addEventListener('click', () => {
    loadAll().catch((err) => showAlert(globalAlert, 'error', err.message));
  });
  document.getElementById('run-scheduler-btn').addEventListener('click', async () => {
    try {
      const res = await api('/api/admin/scheduler/run', { method: 'POST', body: '{}' });
      showAlert(globalAlert, 'info', `Follow-up tick complete: ${JSON.stringify(res.stats || {})}`);
      await loadAll();
    } catch (err) {
      showAlert(globalAlert, 'error', err.message);
    }
  });
  document.getElementById('apply-ticket-filters-btn').addEventListener('click', () => {
    loadTickets().catch((err) => showAlert(globalAlert, 'error', err.message));
  });
  document.getElementById('ticket-filter-search').addEventListener('input', (e) => {
    const q = e.target.value.trim().toLowerCase();
    ticketsSlips.querySelectorAll('.slip').forEach((card) => {
      card.hidden = Boolean(q && !card.textContent.toLowerCase().includes(q));
    });
  });
  document.getElementById('apply-filters-btn').addEventListener('click', () => {
    loadResidents().catch((err) => showAlert(globalAlert, 'error', err.message));
  });
  document.getElementById('tm-close-btn').addEventListener('click', () => ticketModal.classList.add('hidden'));

  document.getElementById('bulk-approve-btn').addEventListener('click', async () => {
    if (!window.confirm('Approve all pending residents verified against official records?')) return;
    try {
      const res = await api('/api/admin/residents/bulk-approve', { method: 'POST', body: '{}' });
      showAlert(globalAlert, 'success', `Bulk approved ${res.approved_count} verified resident(s).`);
      await Promise.all([loadDashboard(), loadResidents(), loadAuditAndCalls()]);
    } catch (err) {
      showAlert(globalAlert, 'error', err.message);
    }
  });

  // Edit & Approve modal
  document.getElementById('edit-cancel-btn').addEventListener('click', () => editModal.classList.add('hidden'));
  editForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = Number(document.getElementById('edit-id').value);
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
      showAlert(globalAlert, 'success', `Approved ${res.name} (Kipps: ${res.kipps_sync_status}).`);
      await Promise.all([loadDashboard(), loadResidents(), loadAuditAndCalls()]);
    } catch (err) {
      showAlert(globalAlert, 'error', err.message);
    }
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
        showAlert(csvResult, 'error', 'CSV file exceeds 2 MB limit.');
        return;
      }
      csv = await f.text();
    }
    try {
      const s = await api('/api/admin/roster/import', {
        method: 'POST',
        body: JSON.stringify({ property_id: Number(csvProperty.value), csv }),
      });
      const dropped = s.guardian_columns_dropped?.length
        ? ` Dropped & hashed guardian columns: ${s.guardian_columns_dropped.join(', ')} (${s.guardian_hashes_stored} hashes stored).`
        : '';
      showAlert(
        csvResult,
        'success',
        `Imported ${s.total_rows} rows — inserted: ${s.inserted}, updated: ${s.updated}, skipped: ${s.skipped}.${dropped}`
      );
      await loadAuditAndCalls();
    } catch (err) {
      showAlert(csvResult, 'error', err.message);
    }
  });

  // Add Technician
  document.getElementById('staff-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/admin/staff', {
        method: 'POST',
        body: JSON.stringify({
          name: document.getElementById('staff-name').value.trim(),
          phone: document.getElementById('staff-phone').value.trim(),
          category: document.getElementById('staff-category').value,
          property_id: Number(csvProperty.value || 1),
        }),
      });
      document.getElementById('staff-form').reset();
      showAlert(globalAlert, 'success', 'Technician added.');
      await loadStaff();
    } catch (err) {
      showAlert(globalAlert, 'error', err.message);
    }
  });

  // Check existing session
  api('/api/auth/me')
    .then(({ user }) => {
      showConsole(user);
      return loadAll();
    })
    .catch(() => showLogin());
})();

(() => {
  const loginView = document.getElementById('login-view');
  const consoleView = document.getElementById('console-view');
  const loginForm = document.getElementById('login-form');
  const loginAlert = document.getElementById('login-alert');
  const globalAlert = document.getElementById('global-alert');
  const rolePill = document.getElementById('role-pill');
  const logoutBtn = document.getElementById('logout-btn');

  const statPending = document.getElementById('stat-pending');
  const statApproved = document.getElementById('stat-approved');
  const statRoster = document.getElementById('stat-roster');
  const statStaff = document.getElementById('stat-staff');

  const residentsTbody = document.getElementById('residents-tbody');
  const staffTbody = document.getElementById('staff-tbody');
  const auditTbody = document.getElementById('audit-tbody');
  const callsTbody = document.getElementById('calls-tbody');
  const propertiesSettings = document.getElementById('properties-settings');
  const csvProperty = document.getElementById('csv-property');
  const csvResult = document.getElementById('csv-result');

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

  function makeBadge(text, cls) {
    const span = document.createElement('span');
    span.className = `badge ${cls}`;
    span.textContent = text;
    return span;
  }

  function makeCell(textOrNode) {
    const td = document.createElement('td');
    if (textOrNode instanceof Node) td.appendChild(textOrNode);
    else td.textContent = textOrNode === null || textOrNode === undefined ? '' : String(textOrNode);
    return td;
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

  function showLogin() {
    loginView.classList.remove('hidden');
    consoleView.classList.add('hidden');
    rolePill.classList.add('hidden');
    logoutBtn.classList.add('hidden');
  }

  function showConsole(user) {
    loginView.classList.add('hidden');
    consoleView.classList.remove('hidden');
    rolePill.textContent = user.admin_label || 'Chief Warden';
    rolePill.classList.remove('hidden');
    logoutBtn.classList.remove('hidden');
  }

  async function loadSummary() {
    const s = await api('/api/admin/summary');
    statPending.textContent = String(s.pending_residents);
    statApproved.textContent = String(s.approved_residents);
    statRoster.textContent = String(s.roster_count);
    statStaff.textContent = String(s.active_staff_count);
  }

  function openEditModal(resident) {
    document.getElementById('edit-id').value = String(resident.id);
    document.getElementById('edit-name').value = resident.name;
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
      td.textContent = 'No matching residents found.';
      td.style.color = '#5a6782';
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
      phoneSpan.style.color = '#5a6782';
      phoneSpan.textContent = r.phone;
      nameTd.appendChild(phoneSpan);
      tr.appendChild(nameTd);

      const locTd = document.createElement('td');
      locTd.textContent = `${r.identifier} • ${r.block_or_building}, ${r.room_or_flat}`;
      locTd.appendChild(document.createElement('br'));
      const propSmall = document.createElement('small');
      propSmall.style.color = '#5a6782';
      propSmall.textContent = `${r.property_name} (${r.zone})`;
      locTd.appendChild(propSmall);
      tr.appendChild(locTd);

      tr.appendChild(
        makeCell(
          r.roster_match
            ? makeBadge('Verified against college data', 'badge-green')
            : makeBadge('Manual check needed', 'badge-orange')
        )
      );

      const statusTd = document.createElement('td');
      const statusClass =
        r.status === 'approved' ? 'badge-green' :
        r.status === 'pending' ? 'badge-blue' :
        r.status === 'rejected' ? 'badge-orange' : 'badge-red';
      statusTd.appendChild(makeBadge(r.status, statusClass));
      if (r.kipps_sync_status) {
        statusTd.appendChild(document.createElement('br'));
        const kSmall = document.createElement('small');
        kSmall.style.color = '#5a6782';
        kSmall.textContent = `Kipps: ${r.kipps_sync_status}`;
        statusTd.appendChild(kSmall);
      }
      if (r.rejection_reason) {
        statusTd.appendChild(document.createElement('br'));
        const rSmall = document.createElement('small');
        rSmall.style.color = '#9a3412';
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
        approveBtn.className = 'btn btn-success btn-sm';
        approveBtn.textContent = 'Approve';
        approveBtn.addEventListener('click', async () => {
          try {
            const res = await api(`/api/admin/residents/${r.id}/approve`, { method: 'POST', body: '{}' });
            showAlert(globalAlert, 'success', `Approved ${res.name} (Kipps: ${res.kipps_sync_status}).`);
            await Promise.all([loadSummary(), loadResidents()]);
          } catch (err) {
            showAlert(globalAlert, 'error', err.message);
          }
        });
        grp.appendChild(approveBtn);

        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'btn btn-secondary btn-sm';
        editBtn.textContent = 'Edit';
        editBtn.addEventListener('click', () => openEditModal(r));
        grp.appendChild(editBtn);
      }

      if (r.status !== 'rejected') {
        const rejectBtn = document.createElement('button');
        rejectBtn.type = 'button';
        rejectBtn.className = 'btn btn-warning btn-sm';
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
            await Promise.all([loadSummary(), loadResidents()]);
          } catch (err) {
            showAlert(globalAlert, 'error', err.message);
          }
        });
        grp.appendChild(rejectBtn);
      }

      if (r.status !== 'blocked') {
        const blockBtn = document.createElement('button');
        blockBtn.type = 'button';
        blockBtn.className = 'btn btn-danger btn-sm';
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
            await Promise.all([loadSummary(), loadResidents()]);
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
      row.className = 'filters-bar';
      const label = document.createElement('strong');
      label.textContent = `${p.name} (${p.admin_label}): `;
      const input = document.createElement('input');
      input.type = 'tel';
      input.value = p.admin_phone;
      const saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = 'btn btn-secondary btn-sm';
      saveBtn.textContent = 'Update Phone';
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
      tr.appendChild(makeCell(s.phone));
      tr.appendChild(makeCell(makeBadge(s.category, 'badge-blue')));
      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = `btn btn-sm ${s.active ? 'btn-success' : 'btn-secondary'}`;
      toggleBtn.textContent = s.active ? 'Active' : 'Inactive';
      toggleBtn.addEventListener('click', async () => {
        try {
          await api(`/api/admin/staff/${s.id}`, {
            method: 'PATCH',
            body: JSON.stringify({ active: !s.active }),
          });
          await Promise.all([loadStaff(), loadSummary()]);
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
      tr.appendChild(makeCell(makeBadge(l.action, 'badge-gray')));
      tr.appendChild(makeCell(l.target || ''));
      auditTbody.appendChild(tr);
    }
    callsTbody.textContent = '';
    for (const c of callData.call_logs || []) {
      const tr = document.createElement('tr');
      tr.appendChild(makeCell(new Date(c.created_at).toLocaleString()));
      tr.appendChild(makeCell(c.direction));
      tr.appendChild(makeCell(c.phone));
      tr.appendChild(makeCell(c.kipps_call_id || '-'));
      tr.appendChild(makeCell(makeBadge(c.outcome || 'unknown', 'badge-blue')));
      callsTbody.appendChild(tr);
    }
  }

  async function loadAll() {
    await Promise.all([loadSummary(), loadResidents(), loadProperties(), loadStaff(), loadAuditAndCalls()]);
  }

  // Tabs
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      const target = btn.dataset.tab;
      ['residents', 'roster', 'staff', 'audit'].forEach((t) => {
        document.getElementById(`tab-${t}`).classList.toggle('hidden', t !== target);
      });
      if (target === 'audit') loadAuditAndCalls().catch(() => {});
    });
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

  document.getElementById('apply-filters-btn').addEventListener('click', () => {
    loadResidents().catch((err) => showAlert(globalAlert, 'error', err.message));
  });

  document.getElementById('bulk-approve-btn').addEventListener('click', async () => {
    if (!window.confirm('Approve all pending residents verified against official records?')) return;
    try {
      const res = await api('/api/admin/residents/bulk-approve', { method: 'POST', body: '{}' });
      showAlert(globalAlert, 'success', `Bulk approved ${res.approved_count} verified resident(s).`);
      await Promise.all([loadSummary(), loadResidents(), loadAuditAndCalls()]);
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
            identifier: document.getElementById('edit-identifier').value.trim(),
            block_or_building: document.getElementById('edit-block').value.trim(),
            room_or_flat: document.getElementById('edit-room').value.trim(),
          },
          send_confirmation: document.getElementById('edit-confirm-call').checked,
        }),
      });
      editModal.classList.add('hidden');
      showAlert(globalAlert, 'success', `Approved ${res.name} (Kipps: ${res.kipps_sync_status}).`);
      await Promise.all([loadSummary(), loadResidents(), loadAuditAndCalls()]);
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
      await Promise.all([loadSummary(), loadAuditAndCalls()]);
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
      await Promise.all([loadStaff(), loadSummary()]);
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

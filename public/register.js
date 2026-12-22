(() => {
  const form = document.getElementById('register-form');
  const propertySelect = document.getElementById('property_id');
  const identifierInput = document.getElementById('identifier');
  const nameInput = document.getElementById('name');
  const blockInput = document.getElementById('block_or_building');
  const roomInput = document.getElementById('room_or_flat');
  const phoneInput = document.getElementById('phone');
  const emailInput = document.getElementById('email');
  const lookupBtn = document.getElementById('lookup-btn');
  const submitBtn = document.getElementById('submit-btn');
  const rosterStatus = document.getElementById('roster-status');
  const formAlert = document.getElementById('form-alert');
  const successCard = document.getElementById('success-card');
  const successMessage = document.getElementById('success-message');
  const successDetails = document.getElementById('success-details');
  const registerAnotherBtn = document.getElementById('register-another-btn');

  const labelIdentifier = document.getElementById('label-identifier');
  const labelBlock = document.getElementById('label-block');
  const labelRoom = document.getElementById('label-room');

  let properties = [];

  function showAlert(el, type, message) {
    el.className = `alert alert-${type}`;
    el.textContent = message;
  }

  function hideAlert(el) {
    el.className = 'alert hidden';
    el.textContent = '';
  }

  function updateFieldLabels() {
    const selectedId = Number(propertySelect.value);
    const prop = properties.find((p) => p.id === selectedId);
    if (!prop || !prop.labels) return;
    labelIdentifier.textContent = prop.labels.identifierLabel;
    labelBlock.textContent = prop.labels.blockLabel;
    labelRoom.textContent = prop.labels.roomLabel;

    if (prop.type === 'society') {
      identifierInput.placeholder = 'e.g. A-402';
      blockInput.placeholder = 'e.g. Tower A';
      roomInput.placeholder = 'e.g. 402';
    } else if (prop.type === 'office') {
      identifierInput.placeholder = 'e.g. EMP1024';
      blockInput.placeholder = 'e.g. Floor 3';
      roomInput.placeholder = 'e.g. Desk 14';
    } else {
      identifierInput.placeholder = 'e.g. MBM2024CS003';
      blockInput.placeholder = 'e.g. Block A';
      roomInput.placeholder = 'e.g. 214';
    }
  }

  async function loadProperties() {
    try {
      const res = await fetch('/api/properties');
      const data = await res.json();
      properties = data.properties || [];
      propertySelect.textContent = '';
      for (const p of properties) {
        const opt = document.createElement('option');
        opt.value = String(p.id);
        opt.textContent = `${p.name} (${p.type})`;
        propertySelect.appendChild(opt);
      }
      updateFieldLabels();
    } catch {
      showAlert(formAlert, 'error', 'Failed to load properties. Please refresh the page.');
    }
  }

  async function lookupRoster() {
    hideAlert(formAlert);
    const propertyId = Number(propertySelect.value);
    const identifier = identifierInput.value.trim();
    if (!identifier) {
      showAlert(rosterStatus, 'warn', 'Please enter your ID first.');
      return;
    }

    lookupBtn.disabled = true;
    try {
      const res = await fetch('/api/roster/lookup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ property_id: propertyId, identifier }),
      });
      const data = await res.json();
      if (!res.ok) {
        showAlert(rosterStatus, 'error', data.error || 'Could not verify ID.');
        return;
      }

      if (data.match && data.entry) {
        nameInput.value = data.entry.name || '';
        blockInput.value = data.entry.block_or_building || '';
        roomInput.value = data.entry.room_or_flat || '';
        if (data.entry.email) emailInput.value = data.entry.email;
        showAlert(
          rosterStatus,
          'success',
          `Verified against official records (${data.entry.identifier}). Please confirm details and enter your own mobile number.`
        );
      } else {
        showAlert(
          rosterStatus,
          'warn',
          'ID not found in preloaded records. You can still submit — the administrator will perform a manual check.'
        );
      }
    } catch {
      showAlert(rosterStatus, 'error', 'Network error while verifying ID.');
    } finally {
      lookupBtn.disabled = false;
    }
  }

  async function handleSubmit(e) {
    e.preventDefault();
    hideAlert(formAlert);
    submitBtn.disabled = true;

    const payload = {
      property_id: Number(propertySelect.value),
      identifier: identifierInput.value.trim(),
      name: nameInput.value.trim(),
      block_or_building: blockInput.value.trim(),
      room_or_flat: roomInput.value.trim(),
      phone: phoneInput.value.trim(),
      email: emailInput.value.trim() || undefined,
    };

    try {
      const res = await fetch('/api/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        showAlert(formAlert, 'error', data.error || 'Registration failed.');
        return;
      }

      form.closest('.card').classList.add('hidden');
      successCard.classList.remove('hidden');
      successMessage.textContent = data.message || 'Request sent.';

      successDetails.textContent = '';
      const lines = [
        ['Property', data.property_name],
        ['ID', data.identifier],
        ['Name', data.name],
        ['Location', `${data.block_or_building}, ${data.room_or_flat} (${data.zone})`],
        ['Mobile', data.phone],
        ...(data.email ? [['Email', data.email]] : []),
        ['Verification', data.roster_match ? 'Verified against official records' : 'Manual check needed'],
        ['Status', data.status],
      ];
      for (const [k, v] of lines) {
        const p = document.createElement('p');
        p.style.margin = '6px 0';
        const strong = document.createElement('strong');
        strong.textContent = `${k}: `;
        p.appendChild(strong);
        p.appendChild(document.createTextNode(String(v || '')));
        successDetails.appendChild(p);
      }
    } catch {
      showAlert(formAlert, 'error', 'Network error while submitting registration.');
    } finally {
      submitBtn.disabled = false;
    }
  }

  propertySelect.addEventListener('change', () => {
    updateFieldLabels();
    hideAlert(rosterStatus);
  });
  lookupBtn.addEventListener('click', lookupRoster);
  form.addEventListener('submit', handleSubmit);
  registerAnotherBtn.addEventListener('click', () => {
    form.reset();
    hideAlert(formAlert);
    hideAlert(rosterStatus);
    successCard.classList.add('hidden');
    form.closest('.card').classList.remove('hidden');
    updateFieldLabels();
  });

  loadProperties();
})();

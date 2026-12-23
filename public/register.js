(() => {
  const form = document.getElementById('register-form');
  const registerCard = document.getElementById('register-card');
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
  const voiceBox = document.getElementById('voice-number-box');
  const voiceValue = document.getElementById('voice-number-value');

  const labelIdentifier = document.getElementById('label-identifier');
  const labelBlock = document.getElementById('label-block');
  const labelRoom = document.getElementById('label-room');

  let properties = [];

  function showAlert(el, type, message, extraClass = '') {
    el.className = `alert alert-${type}${extraClass ? ` ${extraClass}` : ''}`;
    el.textContent = message;
  }

  function hideAlert(el) {
    el.className = 'alert hidden wide';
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
      identifierInput.placeholder = 'Flat ID';
      blockInput.placeholder = 'Building / Tower';
      roomInput.placeholder = 'Flat number';
    } else if (prop.type === 'office') {
      identifierInput.placeholder = 'Employee ID';
      blockInput.placeholder = 'Floor / Wing';
      roomInput.placeholder = 'Desk / Cabin';
    } else {
      identifierInput.placeholder = 'Roll number';
      blockInput.placeholder = 'Hostel / Block';
      roomInput.placeholder = 'Room number';
    }
  }

  async function loadPublicConfig() {
    try {
      const res = await fetch('/api/config/public');
      if (!res.ok) return;
      const data = await res.json();
      if (data.public_voice_number) {
        const cleanNum = String(data.public_voice_number).trim();
        voiceValue.textContent = cleanNum;
        voiceValue.setAttribute('href', `tel:${cleanNum.replace(/[^+\d]/g, '')}`);
        voiceBox.classList.remove('hidden');
      } else {
        voiceBox.classList.add('hidden');
      }
    } catch {
      // Non-fatal: simply keep callout hidden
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
      showAlert(formAlert, 'error', 'Could not load hostel list. Please refresh the page and try again.', 'wide');
    }
  }

  /**
   * Privacy-safe roster lookup:
   * Shows ONLY whether the ID exists + masked name (no email, phone, room, or full details).
   */
  async function lookupRoster() {
    hideAlert(formAlert);
    const propertyId = Number(propertySelect.value);
    const identifier = identifierInput.value.trim();
    if (!identifier) {
      showAlert(rosterStatus, 'warn', 'Enter your ID first.', 'wide');
      return;
    }

    const prevText = lookupBtn.textContent;
    lookupBtn.disabled = true;
    lookupBtn.textContent = 'Checking…';
    try {
      const res = await fetch('/api/roster/lookup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ property_id: propertyId, identifier }),
      });
      const data = await res.json();
      if (!res.ok) {
        showAlert(rosterStatus, 'error', data.error || 'Could not verify ID.', 'wide');
        return;
      }

      if (data.match) {
        const masked = data.masked_name ? `: ${data.masked_name}` : '';
        showAlert(
          rosterStatus,
          'success',
          `ID found in official records (${data.identifier}${masked}). Full details will be matched when you submit.`,
          'wide'
        );
      } else {
        showAlert(
          rosterStatus,
          'warn',
          'ID not found in preloaded records. You can still submit — the Chief Warden will check manually.',
          'wide'
        );
      }
    } catch {
      showAlert(rosterStatus, 'error', 'Network error while verifying ID.', 'wide');
    } finally {
      lookupBtn.disabled = false;
      lookupBtn.textContent = prevText;
    }
  }

  async function handleSubmit(e) {
    e.preventDefault();
    hideAlert(formAlert);
    const prevText = submitBtn.textContent;
    submitBtn.disabled = true;
    submitBtn.textContent = 'Sending…';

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
        showAlert(formAlert, 'error', data.error || 'Registration failed.', 'wide');
        return;
      }

      registerCard.classList.add('hidden');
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
        ['Check result', data.roster_match ? 'Matched official list' : 'Needs Chief Warden check'],
        ['Status', data.status === 'pending' ? 'Waiting for approval' : data.status],
      ];
      for (const [k, v] of lines) {
        const p = document.createElement('p');
        const strong = document.createElement('strong');
        strong.textContent = `${k}: `;
        p.appendChild(strong);
        p.appendChild(document.createTextNode(String(v || '')));
        successDetails.appendChild(p);
      }
    } catch {
      showAlert(formAlert, 'error', 'Network error while submitting registration.', 'wide');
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
    registerCard.classList.remove('hidden');
    updateFieldLabels();
  });

  loadPublicConfig();
  loadProperties();
})();

/**
 * FixMate Business Rules — single source of truth.
 * Never hardcode deadlines, priority, safety words, or thresholds inside prompts.
 */

const PROPERTY_TYPES = ['hostel', 'society', 'office'];

const CATEGORIES = ['electrical', 'plumbing', 'wifi', 'carpentry', 'cleaning', 'other'];

const PRIORITIES = ['normal', 'urgent', 'safety'];

const TICKET_STATUSES = [
  'open',
  'assigned',
  'scheduled',
  'in_progress',
  'resolved',
  'closed',
  'reopened',
  'escalated',
];

const REGISTRATION_STATUSES = ['pending', 'approved', 'rejected', 'blocked'];

/**
 * Kipps Contact `stage` custom field (single_select) options.
 * Mirrored as tag `stage:<slug>`.
 */
const CONTACT_STAGES = [
  'Registered',
  'New complaint',
  'Assigned',
  'Scheduled',
  'In progress',
  'Resolved',
  'Closed',
  'Reopened',
  'Escalated',
];

const STAGE_TO_TAG_MAP = Object.freeze({
  Registered: 'stage:registered',
  'New complaint': 'stage:new-complaint',
  Assigned: 'stage:assigned',
  Scheduled: 'stage:scheduled',
  'In progress': 'stage:in-progress',
  Resolved: 'stage:resolved',
  Closed: 'stage:closed',
  Reopened: 'stage:reopened',
  Escalated: 'stage:escalated',
});

function stageToTag(stage) {
  if (!stage) return null;
  if (STAGE_TO_TAG_MAP[stage]) return STAGE_TO_TAG_MAP[stage];
  const slug = String(stage).trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return slug ? `stage:${slug}` : null;
}

const ALL_STAGE_TAGS = Object.freeze(Object.values(STAGE_TO_TAG_MAP));

const TICKET_STATUS_TO_STAGE = Object.freeze({
  open: 'New complaint',
  assigned: 'Assigned',
  scheduled: 'Scheduled',
  in_progress: 'In progress',
  resolved: 'Resolved',
  closed: 'Closed',
  reopened: 'Reopened',
  escalated: 'Escalated',
});

/**
 * Timers in minutes (DEMO_MODE shrinks 24h -> 2 min, etc. so escalation plays live).
 */
function getTimers(demoMode = false) {
  if (demoMode) {
    return {
      dueMinutes: {
        normal: 2,
        urgent: 1,
        safety: 0, // immediate escalation
      },
      graceAfterReminderMinutes: 1,
      voiceFallbackAfterReminderMinutes: 1,
      scheduledReminderBeforeMinutes: 1,
      scheduledGraceMinutes: 1,
      ratingDelayMinutes: 3,
      repeatFaultWindowDays: 30,
      repeatFaultAlertCooldownDays: 7,
      repeatFaultThreshold: 3,
      maxReopensBeforeEscalation: 2,
    };
  }
  return {
    dueMinutes: {
      normal: 24 * 60,
      urgent: 4 * 60,
      safety: 0,
    },
    graceAfterReminderMinutes: 60,
    voiceFallbackAfterReminderMinutes: 90,
    scheduledReminderBeforeMinutes: 30,
    scheduledGraceMinutes: 60,
    ratingDelayMinutes: 24 * 60,
    repeatFaultWindowDays: 30,
    repeatFaultAlertCooldownDays: 7,
    repeatFaultThreshold: 3,
    maxReopensBeforeEscalation: 2,
  };
}

/**
 * Validate `scheduled_for` ISO 8601 datetime (interpreted in Asia/Kolkata if no offset given).
 * Must be strictly in the future and within 7 days.
 */
function validateScheduledFor(rawIso, now = new Date()) {
  if (!rawIso || typeof rawIso !== 'string') {
    return {
      ok: false,
      message: 'Kripya sahi date aur time batayein (ISO format, agle 7 dino ke andar).',
    };
  }
  let s = rawIso.trim();
  // Match YYYY-MM-DDTHH:mm(:ss)?(.sss)? with optional timezone offset or Z
  const isoMatch = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(Z|[+-]\d{2}:?\d{2})?$/i.exec(s);
  if (!isoMatch) {
    return {
      ok: false,
      message: 'Date aur time samajh nahi aaya. Kripya agle 7 dino ke andar ka date aur time batayein.',
    };
  }
  if (!isoMatch[4]) {
    // Treat naive local timestamps as Asia/Kolkata (+05:30)
    const secs = isoMatch[3] || '00';
    s = `${isoMatch[1]}T${isoMatch[2]}:${secs}+05:30`;
  }
  const date = new Date(s);
  if (Number.isNaN(date.getTime())) {
    return {
      ok: false,
      message: 'Date aur time invalid hai. Kripya sahi slot batayein.',
    };
  }
  const nowMs = now.getTime();
  const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
  if (date.getTime() <= nowMs) {
    return {
      ok: false,
      message: 'Yeh time beet chuka hai. Kripya aage ka koi future time batayein.',
    };
  }
  if (date.getTime() > nowMs + sevenDaysMs) {
    return {
      ok: false,
      message: 'Slot agle 7 dino ke andar hona chahiye. Kripya jaldi ka time batayein.',
    };
  }
  return { ok: true, date };
}

/**
 * Format a Date into spoken-friendly Asia/Kolkata day + time.
 */
function formatIstSlot(date, now = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const dateFmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const displayDayFmt = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
  });
  const timeFmt = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });

  const targetDay = dateFmt.format(d);
  const todayDay = dateFmt.format(now);
  const tomorrowDay = dateFmt.format(new Date(now.getTime() + 24 * 60 * 60 * 1000));

  let day = displayDayFmt.format(d);
  if (targetDay === todayDay) day = 'aaj';
  else if (targetDay === tomorrowDay) day = 'kal';

  const time = timeFmt.format(d);
  return { day, time, full: `${day} ${time}` };
}

function computeDueAt(priority, demoMode = false, fromDate = new Date()) {
  const timers = getTimers(demoMode);
  const mins = timers.dueMinutes[priority] ?? timers.dueMinutes.normal;
  return new Date(fromDate.getTime() + mins * 60 * 1000);
}

const SAFETY_KEYWORDS = [
  'sparking',
  'spark',
  'short circuit',
  'current lag',
  'shock',
  'gas smell',
  'gas leak',
  'lpg',
  'fire',
  'aag',
  'smoke',
  'dhua',
  'flooding near electric',
  'water in switch',
  'switch se pani',
  'lift stuck',
  'elevator stuck',
  'stuck in lift',
];

const URGENT_KEYWORDS = [
  'exam',
  'no water',
  'paani nahi',
  'pani nahi',
  'no electricity',
  'bijli nahi',
  'power cut',
  'flood',
  'burst pipe',
  'main switch',
  'no light',
  'light nahi',
  'dark',
  'toilet blocked',
  'overflow',
  'urgent',
  'turant',
  'abhi',
];

const CATEGORY_KEYWORDS = {
  electrical: ['fan', 'pankha', 'light', 'bulb', 'tube', 'switch', 'socket', 'plug', 'ac', 'cooler', 'geyser', 'wiring', 'mcb', 'fuse', 'spark', 'bijli', 'power', 'current', 'voltage'],
  plumbing: ['tap', 'nal', 'leak', 'pipe', 'water', 'paani', 'pani', 'flush', 'toilet', 'washroom', 'bathroom', 'sink', 'drain', 'choke', 'shower', 'tank', 'motor'],
  wifi: ['wifi', 'wi-fi', 'internet', 'router', 'lan', 'network', 'net', 'broadband', 'ethernet', 'speed', 'disconnect'],
  carpentry: ['bed', 'door', 'darwaza', 'window', 'khidki', 'lock', 'latch', 'almirah', 'cupboard', 'chair', 'table', 'desk', 'hinge', 'handle', 'wood', 'toot'],
  cleaning: ['clean', 'safai', 'garbage', 'kachra', 'dust', 'smell', 'badbu', 'mosquito', 'machhar', 'pest', 'cockroach', 'sweep', 'mop', 'corridor dirty'],
};

/**
 * Deterministic rule-based classification (used alongside LLM suggestions; safety always wins).
 */
function classifyComplaint(text, hintCategory = null, hintPriority = null) {
  const lower = String(text || '').toLowerCase();

  let category = CATEGORIES.includes(hintCategory) ? hintCategory : null;
  if (!category) {
    for (const [cat, words] of Object.entries(CATEGORY_KEYWORDS)) {
      if (words.some((w) => lower.includes(w))) {
        category = cat;
        break;
      }
    }
  }
  if (!category) category = 'other';

  let priority = PRIORITIES.includes(hintPriority) ? hintPriority : 'normal';
  if (SAFETY_KEYWORDS.some((w) => lower.includes(w))) {
    priority = 'safety';
  } else if (priority === 'normal' && URGENT_KEYWORDS.some((w) => lower.includes(w))) {
    priority = 'urgent';
  }

  return { category, priority };
}

function getPropertyFieldLabels(propertyType) {
  if (propertyType === 'society') {
    return {
      identifierLabel: 'Flat Number',
      blockLabel: 'Building / Tower',
      roomLabel: 'Flat / Wing',
      adminLabel: 'Society Manager',
    };
  }
  if (propertyType === 'office') {
    return {
      identifierLabel: 'Employee ID',
      blockLabel: 'Floor / Wing',
      roomLabel: 'Desk / Cabin',
      adminLabel: 'Facility Manager',
    };
  }
  return {
    identifierLabel: 'Roll Number',
    blockLabel: 'Hostel / Block',
    roomLabel: 'Room Number',
    adminLabel: 'Chief Warden',
  };
}

/**
 * Default zone derived from block and room (e.g., "Block A - Floor 2") for repeat-fault detection.
 */
function deriveZone(block, room) {
  const b = String(block || '').trim();
  const r = String(room || '').trim();
  const digits = r.replace(/\D/g, '');
  const floor = digits.length >= 3 ? `Floor ${digits[0]}` : digits.length > 0 ? 'Ground/1' : '';
  if (b && floor) return `${b} - ${floor}`;
  if (b) return b;
  if (floor) return floor;
  return 'General';
}

module.exports = {
  PROPERTY_TYPES,
  CATEGORIES,
  PRIORITIES,
  TICKET_STATUSES,
  REGISTRATION_STATUSES,
  CONTACT_STAGES,
  STAGE_TO_TAG_MAP,
  ALL_STAGE_TAGS,
  TICKET_STATUS_TO_STAGE,
  stageToTag,
  getTimers,
  computeDueAt,
  validateScheduledFor,
  formatIstSlot,
  SAFETY_KEYWORDS,
  URGENT_KEYWORDS,
  classifyComplaint,
  getPropertyFieldLabels,
  deriveZone,
};

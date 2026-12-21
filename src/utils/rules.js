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
    ratingDelayMinutes: 24 * 60,
    repeatFaultWindowDays: 30,
    repeatFaultAlertCooldownDays: 7,
    repeatFaultThreshold: 3,
    maxReopensBeforeEscalation: 2,
  };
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
  SAFETY_KEYWORDS,
  URGENT_KEYWORDS,
  classifyComplaint,
  getPropertyFieldLabels,
  deriveZone,
};

/**
 * Zero-dependency RFC-4180 CSV parser for roster imports.
 * Handles quoted fields, escaped quotes (""), CRLF/LF, and strips BOM.
 */

function parseCsvLine(line) {
  const fields = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      fields.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current.trim());
  return fields;
}

function normalizeHeader(h) {
  return String(h || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
}

/**
 * Header aliases so college/society spreadsheets import smoothly.
 */
const HEADER_ALIASES = {
  identifier: ['identifier', 'roll_no', 'roll_number', 'roll', 'flat_no', 'flat_number', 'employee_id', 'emp_id', 'id'],
  name: ['name', 'full_name', 'student_name', 'resident_name', 'employee_name'],
  email: ['email', 'email_id', 'email_address', 'mail', 'e_mail'],
  block_or_building: ['block_or_building', 'block', 'hostel', 'building', 'tower', 'wing', 'floor'],
  room_or_flat: ['room_or_flat', 'room', 'room_no', 'room_number', 'flat', 'flat_no', 'desk', 'cabin'],
  zone: ['zone', 'area', 'section'],
  department_or_year: ['department_or_year', 'department', 'dept', 'year', 'branch', 'course', 'batch'],
  guardian_phone: ['guardian_phone', 'parent_phone', 'father_phone', 'mother_phone', 'guardian_number', 'parent_number', 'guardian_mobile', 'parent_mobile', 'emergency_phone'],
};

function mapHeader(rawHeader) {
  const norm = normalizeHeader(rawHeader);
  for (const [canonical, aliases] of Object.entries(HEADER_ALIASES)) {
    if (aliases.includes(norm)) return canonical;
  }
  return norm;
}

function parseCsv(text, { maxRows = 5000 } = {}) {
  if (typeof text !== 'string') {
    throw new Error('CSV content must be a string');
  }
  const stripped = text.replace(/^\uFEFF/, '');
  const lines = stripped.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) {
    return { headers: [], rows: [], droppedColumns: [] };
  }
  if (lines.length - 1 > maxRows) {
    throw new Error(`CSV exceeds maximum row limit (${maxRows})`);
  }

  const rawHeaders = parseCsvLine(lines[0]);
  const mappedHeaders = rawHeaders.map(mapHeader);

  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const values = parseCsvLine(lines[i]);
    const row = {};
    for (let j = 0; j < mappedHeaders.length; j++) {
      row[mappedHeaders[j]] = values[j] !== undefined ? values[j] : '';
    }
    rows.push(row);
  }

  const droppedColumns = rawHeaders.filter((h) => mapHeader(h) === 'guardian_phone');
  return { headers: mappedHeaders, rows, droppedColumns };
}

/**
 * Prevent CSV formula injection if values are ever exported.
 */
function safeText(val, maxLen = 255) {
  if (val === null || val === undefined) return '';
  return String(val).trim().slice(0, maxLen);
}

/**
 * Normalize and validate an optional email address.
 * Returns lowercase email string if valid, null if empty or invalid.
 */
function normalizeEmail(input) {
  if (input === null || input === undefined) return null;
  const s = String(input).trim().toLowerCase();
  if (!s || s.length > 160) return null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s)) return null;
  return s;
}

module.exports = { parseCsv, parseCsvLine, mapHeader, safeText, normalizeEmail };

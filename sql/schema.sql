-- FixMate Database Schema (MySQL 8+)
-- Idempotent: safe to re-run without dropping existing data.

CREATE TABLE IF NOT EXISTS properties (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(150) NOT NULL,
  type ENUM('hostel', 'society', 'office') NOT NULL,
  admin_label VARCHAR(80) NOT NULL DEFAULT 'Chief Warden',
  admin_phone VARCHAR(20) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_property_name_type (name, type)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS users (
  id INT AUTO_INCREMENT PRIMARY KEY,
  property_id INT NOT NULL,
  role ENUM('admin', 'technician', 'resident') NOT NULL,
  name VARCHAR(120) NOT NULL,
  phone VARCHAR(20) NOT NULL,
  email VARCHAR(160) NULL,
  password_hash VARCHAR(255) NULL,
  status ENUM('active', 'inactive', 'blocked') NOT NULL DEFAULT 'active',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_users_phone (phone),
  UNIQUE KEY uq_users_email (email),
  KEY idx_users_property_role (property_id, role),
  CONSTRAINT fk_users_property FOREIGN KEY (property_id) REFERENCES properties(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS roster (
  id INT AUTO_INCREMENT PRIMARY KEY,
  property_id INT NOT NULL,
  identifier VARCHAR(64) NOT NULL,
  name VARCHAR(120) NOT NULL,
  email VARCHAR(160) NULL,
  block_or_building VARCHAR(80) NOT NULL,
  room_or_flat VARCHAR(40) NOT NULL,
  zone VARCHAR(80) NOT NULL,
  department_or_year VARCHAR(80) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_roster_property_identifier (property_id, identifier),
  KEY idx_roster_property_identifier (property_id, identifier),
  CONSTRAINT fk_roster_property FOREIGN KEY (property_id) REFERENCES properties(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Stores ONLY salted SHA-256 hashes of guardian/parent numbers stripped during CSV import.
-- Raw guardian phone numbers are NEVER stored in the database.
CREATE TABLE IF NOT EXISTS guardian_phone_hashes (
  id INT AUTO_INCREMENT PRIMARY KEY,
  property_id INT NOT NULL,
  phone_hash CHAR(64) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_guardian_hash_property (property_id, phone_hash),
  CONSTRAINT fk_guardian_hash_property FOREIGN KEY (property_id) REFERENCES properties(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS residents (
  id INT AUTO_INCREMENT PRIMARY KEY,
  property_id INT NOT NULL,
  name VARCHAR(120) NOT NULL,
  phone VARCHAR(20) NOT NULL,
  email VARCHAR(160) NULL,
  identifier VARCHAR(64) NOT NULL,
  block_or_building VARCHAR(80) NOT NULL,
  room_or_flat VARCHAR(40) NOT NULL,
  zone VARCHAR(80) NOT NULL,
  status ENUM('pending', 'approved', 'rejected', 'blocked') NOT NULL DEFAULT 'pending',
  roster_match TINYINT(1) NOT NULL DEFAULT 0,
  rejection_reason VARCHAR(255) NULL,
  approved_by INT NULL,
  approved_at DATETIME NULL,
  kipps_contact_id VARCHAR(64) NULL,
  kipps_sync_status VARCHAR(40) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_residents_phone (phone),
  KEY idx_residents_phone (phone),
  KEY idx_residents_property_status (property_id, status),
  CONSTRAINT fk_residents_property FOREIGN KEY (property_id) REFERENCES properties(id),
  CONSTRAINT fk_residents_approved_by FOREIGN KEY (approved_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS staff (
  id INT AUTO_INCREMENT PRIMARY KEY,
  property_id INT NOT NULL,
  name VARCHAR(120) NOT NULL,
  phone VARCHAR(20) NOT NULL,
  category ENUM('electrical', 'plumbing', 'wifi', 'carpentry', 'cleaning', 'other') NOT NULL,
  active TINYINT(1) NOT NULL DEFAULT 1,
  kipps_contact_id VARCHAR(64) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_staff_phone (phone),
  KEY idx_staff_property_category (property_id, category, active),
  CONSTRAINT fk_staff_property FOREIGN KEY (property_id) REFERENCES properties(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS tickets (
  id INT AUTO_INCREMENT PRIMARY KEY,
  property_id INT NOT NULL,
  resident_id INT NOT NULL,
  location VARCHAR(120) NOT NULL,
  zone VARCHAR(80) NOT NULL,
  category ENUM('electrical', 'plumbing', 'wifi', 'carpentry', 'cleaning', 'other') NOT NULL,
  priority ENUM('normal', 'urgent', 'safety') NOT NULL DEFAULT 'normal',
  description TEXT NOT NULL,
  availability VARCHAR(200) NULL,
  channel ENUM('voice', 'whatsapp', 'web') NOT NULL DEFAULT 'voice',
  status ENUM('open', 'assigned', 'scheduled', 'in_progress', 'resolved', 'closed', 'reopened', 'escalated') NOT NULL DEFAULT 'open',
  assigned_to INT NULL,
  due_at DATETIME NOT NULL,
  scheduled_for DATETIME NULL,
  scheduled_reminder_sent_at DATETIME NULL,
  reminder_sent_at DATETIME NULL,
  voice_fallback_sent_at DATETIME NULL,
  escalated_at DATETIME NULL,
  resolved_at DATETIME NULL,
  closed_at DATETIME NULL,
  rating_requested_at DATETIME NULL,
  reopen_count INT NOT NULL DEFAULT 0,
  missed_visit_count INT NOT NULL DEFAULT 0,
  confirmation_retry_at DATETIME NULL,
  rating TINYINT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_tickets_repeat_fault (property_id, zone, category, created_at),
  KEY idx_tickets_status_due (status, due_at),
  CONSTRAINT fk_tickets_property FOREIGN KEY (property_id) REFERENCES properties(id),
  CONSTRAINT fk_tickets_resident FOREIGN KEY (resident_id) REFERENCES residents(id),
  CONSTRAINT fk_tickets_staff FOREIGN KEY (assigned_to) REFERENCES staff(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS ticket_events (
  id INT AUTO_INCREMENT PRIMARY KEY,
  ticket_id INT NOT NULL,
  event_type VARCHAR(60) NOT NULL,
  note TEXT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_ticket_events_ticket (ticket_id, created_at),
  CONSTRAINT fk_ticket_events_ticket FOREIGN KEY (ticket_id) REFERENCES tickets(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS call_logs (
  id INT AUTO_INCREMENT PRIMARY KEY,
  ticket_id INT NULL,
  phone VARCHAR(20) NOT NULL,
  direction ENUM('inbound', 'outbound') NOT NULL,
  kipps_call_id VARCHAR(120) NULL,
  outcome VARCHAR(80) NULL,
  purpose VARCHAR(60) NULL,
  recipient_role VARCHAR(30) NULL,
  recipient_name VARCHAR(120) NULL,
  recipient_id INT NULL,
  resident_id INT NULL,
  message_text VARCHAR(1000) NULL,
  category VARCHAR(40) NULL,
  location VARCHAR(120) NULL,
  complaint_snapshot VARCHAR(300) NULL,
  `trigger` VARCHAR(30) NULL,
  attempt_no INT NULL,
  call_status VARCHAR(40) NULL,
  deferred_until DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_call_logs_ticket (ticket_id),
  KEY idx_call_logs_phone (phone),
  KEY idx_call_logs_purpose (purpose),
  KEY idx_call_logs_created (created_at),
  CONSTRAINT fk_call_logs_ticket FOREIGN KEY (ticket_id) REFERENCES tickets(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS audit_log (
  id INT AUTO_INCREMENT PRIMARY KEY,
  actor_id INT NULL,
  action VARCHAR(100) NOT NULL,
  target VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_audit_log_created (created_at),
  CONSTRAINT fk_audit_log_actor FOREIGN KEY (actor_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Tracks repeat-fault admin alerts so each (property, zone, category) alerts at most once per 7 days.
CREATE TABLE IF NOT EXISTS repeat_alerts (
  id INT AUTO_INCREMENT PRIMARY KEY,
  property_id INT NOT NULL,
  zone VARCHAR(80) NOT NULL,
  category ENUM('electrical', 'plumbing', 'wifi', 'carpentry', 'cleaning', 'other') NOT NULL,
  ticket_count INT NOT NULL DEFAULT 0,
  last_alerted_at DATETIME NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_repeat_alert_zone_cat (property_id, zone, category),
  CONSTRAINT fk_repeat_alerts_property FOREIGN KEY (property_id) REFERENCES properties(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Failure-safe retry queue so no Kipps Contact sync is ever lost when Kipps is down.
CREATE TABLE IF NOT EXISTS kipps_sync_queue (
  id INT AUTO_INCREMENT PRIMARY KEY,
  entity_type ENUM('resident', 'ticket', 'staff') NOT NULL,
  entity_id INT NOT NULL,
  phone VARCHAR(20) NOT NULL,
  name VARCHAR(120) NULL,
  payload_json JSON NOT NULL,
  attempts INT NOT NULL DEFAULT 0,
  max_attempts INT NOT NULL DEFAULT 5,
  status ENUM('pending', 'synced', 'failed') NOT NULL DEFAULT 'pending',
  last_error VARCHAR(255) NULL,
  next_retry_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_kipps_sync_pending (status, next_retry_at),
  KEY idx_kipps_sync_entity (entity_type, entity_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

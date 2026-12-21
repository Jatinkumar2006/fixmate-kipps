-- FixMate Demo Seed Data (MBM Boys Hostel, Jodhpur)
-- Idempotent via INSERT IGNORE.
-- Admin user password hash & guardian_phone_hashes are seeded by scripts/setup-db.js
-- so no plaintext passwords or raw guardian numbers are committed to SQL.

INSERT IGNORE INTO properties (id, name, type, admin_label, admin_phone) VALUES
  (1, 'MBM Boys Hostel, Jodhpur', 'hostel', 'Chief Warden', '+919829000001'),
  (2, 'Sunrise Residency, Jodhpur', 'society', 'Society Manager', '+919829000002'),
  (3, 'Aravalli Tech Park, Jaipur', 'office', 'Facility Manager', '+919829000003');

-- Technicians (one per category for MBM Boys Hostel)
INSERT IGNORE INTO staff (property_id, name, phone, category, active) VALUES
  (1, 'Ramesh Kumar', '+919829100001', 'electrical', 1),
  (1, 'Suresh Meghwal', '+919829100002', 'plumbing', 1),
  (1, 'Vikram Rathore', '+919829100003', 'wifi', 1),
  (1, 'Mahendra Suthar', '+919829100004', 'carpentry', 1),
  (1, 'Deepak Harijan', '+919829100005', 'cleaning', 1),
  (1, 'Kailash Bishnoi', '+919829100006', 'other', 1);

-- 20-row sample official roster (NO phone numbers in roster)
INSERT IGNORE INTO roster (property_id, identifier, name, block_or_building, room_or_flat, zone, department_or_year) VALUES
  (1, 'MBM2024CS001', 'Aarav Sharma', 'Block A', '214', 'Block A - Floor 2', 'CSE - 2nd Year'),
  (1, 'MBM2024CS002', 'Rohan Verma', 'Block A', '215', 'Block A - Floor 2', 'CSE - 2nd Year'),
  (1, 'MBM2024CS003', 'Kartik Joshi', 'Block A', '216', 'Block A - Floor 2', 'CSE - 2nd Year'),
  (1, 'MBM2024CS004', 'Pranav Mathur', 'Block A', '104', 'Block A - Floor 1', 'CSE - 1st Year'),
  (1, 'MBM2024CS005', 'Harshvardhan Singh', 'Block A', '108', 'Block A - Floor 1', 'CSE - 1st Year'),
  (1, 'MBM2024EE001', 'Ankit Purohit', 'Block A', '302', 'Block A - Floor 3', 'EE - 3rd Year'),
  (1, 'MBM2024EE002', 'Devendra Gehlot', 'Block A', '305', 'Block A - Floor 3', 'EE - 3rd Year'),
  (1, 'MBM2024ME001', 'Siddharth Bohra', 'Block B', '101', 'Block B - Floor 1', 'ME - 2nd Year'),
  (1, 'MBM2024ME002', 'Nikhil Solanki', 'Block B', '106', 'Block B - Floor 1', 'ME - 2nd Year'),
  (1, 'MBM2024ME003', 'Yashwant Mali', 'Block B', '203', 'Block B - Floor 2', 'ME - 3rd Year'),
  (1, 'MBM2024CE001', 'Abhishek Choudhary', 'Block B', '208', 'Block B - Floor 2', 'CE - 2nd Year'),
  (1, 'MBM2024CE002', 'Mohit Dave', 'Block B', '211', 'Block B - Floor 2', 'CE - 2nd Year'),
  (1, 'MBM2024CE003', 'Piyush Tak', 'Block B', '304', 'Block B - Floor 3', 'CE - 4th Year'),
  (1, 'MBM2024EC001', 'Lakshya Agarwal', 'Block C', '102', 'Block C - Floor 1', 'ECE - 1st Year'),
  (1, 'MBM2024EC002', 'Vivek Bhati', 'Block C', '109', 'Block C - Floor 1', 'ECE - 1st Year'),
  (1, 'MBM2024EC003', 'Gaurav Panwar', 'Block C', '201', 'Block C - Floor 2', 'ECE - 2nd Year'),
  (1, 'MBM2024IT001', 'Tushar Jain', 'Block C', '207', 'Block C - Floor 2', 'IT - 3rd Year'),
  (1, 'MBM2024IT002', 'Mayank Khandelwal', 'Block C', '212', 'Block C - Floor 2', 'IT - 3rd Year'),
  (1, 'MBM2024IT003', 'Ayush Gupta', 'Block C', '301', 'Block C - Floor 3', 'IT - 4th Year'),
  (1, 'MBM2024IT004', 'Kunal Mehta', 'Block C', '309', 'Block C - Floor 3', 'IT - 4th Year');

-- 5 sample residents (mix of approved, pending, rejected)
INSERT IGNORE INTO residents (property_id, name, phone, identifier, block_or_building, room_or_flat, zone, status, roster_match, rejection_reason) VALUES
  (1, 'Aarav Sharma', '+919829200001', 'MBM2024CS001', 'Block A', '214', 'Block A - Floor 2', 'approved', 1, NULL),
  (1, 'Rohan Verma', '+919829200002', 'MBM2024CS002', 'Block A', '215', 'Block A - Floor 2', 'approved', 1, NULL),
  (1, 'Ankit Purohit', '+919829200003', 'MBM2024EE001', 'Block A', '302', 'Block A - Floor 3', 'pending', 1, NULL),
  (1, 'Ritvik Unknown', '+919829200004', 'MBM2024ZZ999', 'Block B', '220', 'Block B - Floor 2', 'pending', 0, NULL),
  (1, 'Vikash Old', '+919829200005', 'MBM2020CE088', 'Block B', '110', 'Block B - Floor 1', 'rejected', 0, 'Not enrolled in current semester');

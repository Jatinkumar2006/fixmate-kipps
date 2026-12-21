#!/usr/bin/env node
/**
 * FixMate DB setup script:
 *   1. Creates the database if it doesn't exist.
 *   2. Executes sql/schema.sql (idempotent).
 *   3. Executes sql/seed.sql (idempotent).
 *   4. Seeds the Chief Warden admin user with bcryptjs password hash.
 *   5. Imports hashed guardian phone numbers from data/sample-roster.csv
 *      (raw guardian numbers are NEVER stored in the DB).
 */

const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');
const { config } = require('../src/config');
const { hashGuardianPhone, normalizePhone } = require('../src/utils/phone');
const { parseCsv } = require('../src/utils/csv');

async function main() {
  const rootConn = await mysql.createConnection({
    host: config.db.host,
    port: config.db.port,
    user: config.db.user,
    password: config.db.password,
    allowPublicKeyRetrieval: config.db.allowPublicKeyRetrieval,
    multipleStatements: true,
    timezone: 'Z',
  });

  const dbName = config.db.database.replace(/[^a-zA-Z0-9_]/g, '');
  if (!dbName) {
    throw new Error('Invalid DB_NAME');
  }

  console.log(`Ensuring database '${dbName}' exists...`);
  await rootConn.query(
    `CREATE DATABASE IF NOT EXISTS \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
  );
  await rootConn.query(`USE \`${dbName}\``);

  const schemaSql = fs.readFileSync(path.resolve(__dirname, '..', 'sql', 'schema.sql'), 'utf8');
  console.log('Applying sql/schema.sql...');
  await rootConn.query(schemaSql);

  const seedSql = fs.readFileSync(path.resolve(__dirname, '..', 'sql', 'seed.sql'), 'utf8');
  console.log('Applying sql/seed.sql...');
  await rootConn.query(seedSql);

  // Seed Chief Warden admin account using bcryptjs
  const adminPhone = normalizePhone(config.seed.adminPhone) || '+919829000001';
  const adminEmail = String(config.seed.adminEmail || 'warden@mbmhostel.edu.in').trim().toLowerCase();
  const passwordHash = await bcrypt.hash(config.seed.adminPassword, 10);

  await rootConn.execute(
    `INSERT INTO users (property_id, role, name, phone, email, password_hash, status)
     VALUES (1, 'admin', 'Chief Warden', ?, ?, ?, 'active')
     ON DUPLICATE KEY UPDATE email = VALUES(email), name = VALUES(name)`,
    [adminPhone, adminEmail, passwordHash]
  );
  console.log(`Seeded admin login: email=${adminEmail} phone=${adminPhone} (password from SEED_ADMIN_PASSWORD in .env)`);

  // Seed hashed guardian numbers from sample-roster.csv (never storing raw numbers)
  const sampleCsvPath = path.resolve(__dirname, '..', 'data', 'sample-roster.csv');
  if (fs.existsSync(sampleCsvPath)) {
    const { rows } = parseCsv(fs.readFileSync(sampleCsvPath, 'utf8'));
    let hashedCount = 0;
    for (const row of rows) {
      if (row.guardian_phone) {
        const hash = hashGuardianPhone(row.guardian_phone, config.security.guardianHashSalt);
        if (hash) {
          await rootConn.execute(
            'INSERT IGNORE INTO guardian_phone_hashes (property_id, phone_hash) VALUES (1, ?)',
            [hash]
          );
          hashedCount++;
        }
      }
    }
    console.log(`Seeded ${hashedCount} hashed guardian phone entries (raw numbers dropped).`);
  }

  await rootConn.end();
  console.log('Database setup complete.');
}

main().catch((err) => {
  console.error('Database setup failed:', err.code || err.message);
  process.exit(1);
});

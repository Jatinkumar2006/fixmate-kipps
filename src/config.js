require('dotenv').config();

const toBool = (val, fallback = false) => {
  if (val === undefined || val === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(val).trim().toLowerCase());
};

const { normalizePhone } = require('./utils/phone');

function parseAllowlist(raw) {
  if (!raw) return [];
  return String(raw)
    .split(',')
    .map((p) => normalizePhone(p.trim()))
    .filter(Boolean);
}

const config = {
  port: Number(process.env.PORT) || 3000,
  nodeEnv: process.env.NODE_ENV || 'development',
  publicUrl: (process.env.PUBLIC_URL || 'http://localhost:3000').replace(/\/+$/, ''),
  publicVoiceNumber: (process.env.PUBLIC_VOICE_NUMBER || '').trim(),
  demoMode: toBool(process.env.DEMO_MODE, false),
  allowIdentifierFallback: toBool(
    process.env.ALLOW_IDENTIFIER_FALLBACK,
    toBool(process.env.DEMO_MODE, false)
  ),
  mockCalls: toBool(process.env.MOCK_CALLS, true),
  outboundEnabled: toBool(process.env.OUTBOUND_ENABLED, false),
  outboundAllowlist: parseAllowlist(process.env.OUTBOUND_ALLOWLIST),
  callWindowStart: (process.env.CALL_WINDOW_START || '08:00').trim(),
  callWindowEnd: (process.env.CALL_WINDOW_END || '21:00').trim(),
  outboundDailyCap: Math.max(0, Number(process.env.OUTBOUND_DAILY_CAP) || 30),
  activeChannel: (process.env.ACTIVE_CHANNEL || 'voice').toLowerCase(),

  db: {
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT) || 3306,
    database: process.env.DB_NAME || 'fixmate',
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    // Local MySQL 8 caching_sha2_password over non-TLS localhost needs public key retrieval
    allowPublicKeyRetrieval: toBool(
      process.env.DB_ALLOW_PUBLIC_KEY_RETRIEVAL,
      ['127.0.0.1', 'localhost'].includes((process.env.DB_HOST || '127.0.0.1').trim().toLowerCase())
    ),
  },

  security: {
    sessionSecret: process.env.SESSION_SECRET || 'dev-only-insecure-session-secret-change-me',
    agentApiKey: process.env.AGENT_API_KEY || '',
    guardianHashSalt: process.env.GUARDIAN_HASH_SALT || 'dev-only-guardian-salt-change-me',
    csvMaxBytes: 2 * 1024 * 1024, // 2 MB limit
    csvMaxRows: 5000,
  },

  kipps: {
    baseUrl: (process.env.KIPPS_BASE_URL || 'https://backend.kipps.ai').replace(/\/+$/, ''),
    apiKey: (process.env.KIPPS_API_KEY || '').trim(),
    // Default raw key ('none'). Supported: none, Bearer, Api-Key, Token (case-insensitive)
    authPrefix: (process.env.KIPPS_AUTH_PREFIX ?? process.env.KIPPS_AUTH_SCHEME ?? 'none').trim(),
    orgId: (process.env.KIPPS_ORG_ID || '').trim(),
    voicebotId: (process.env.KIPPS_VOICEBOT_ID || '').trim(),
    outboundVoicebotId: (process.env.KIPPS_OUTBOUND_VOICEBOT_ID || '').trim(),
    outboundCampaignUuid: (process.env.KIPPS_OUTBOUND_CAMPAIGN_UUID || '').trim(),
    outboundNodeId: (process.env.KIPPS_OUTBOUND_NODE_ID || '').trim(),
    whatsappAgentUuid: (process.env.KIPPS_WHATSAPP_AGENT_UUID || '').trim(),
    whatsappNumber: (process.env.KIPPS_WHATSAPP_NUMBER || '').trim(),
  },

  seed: {
    adminEmail: process.env.SEED_ADMIN_EMAIL || 'warden@mbmhostel.edu.in',
    adminPhone: process.env.SEED_ADMIN_PHONE || '+919829000001',
    adminPassword: process.env.SEED_ADMIN_PASSWORD || 'ChangeMe@123',
  },
};

function isKippsConfigured() {
  return Boolean(
    config.kipps.apiKey &&
    !config.kipps.apiKey.includes('your_kipps_api_key') &&
    !config.kipps.apiKey.includes('replace_with')
  );
}

module.exports = { config, isKippsConfigured };

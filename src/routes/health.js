const express = require('express');
const db = require('../db');
const { config, isKippsConfigured } = require('../config');

const router = express.Router();

router.get('/health', async (req, res) => {
  let dbOk = false;
  try {
    dbOk = await db.ping();
  } catch {
    dbOk = false;
  }

  return res.status(dbOk ? 200 : 503).json({
    ok: dbOk,
    service: 'fixmate',
    db: dbOk ? 'connected' : 'disconnected',
    kippsConfigured: isKippsConfigured(),
    activeChannel: config.activeChannel,
    demoMode: config.demoMode,
    mockCalls: config.mockCalls,
    timestamp: new Date().toISOString(),
  });
});

module.exports = router;

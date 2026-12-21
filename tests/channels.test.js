const test = require('node:test');
const assert = require('node:assert/strict');

const { buildAuthHeaders, createKippsClient } = require('../src/services/kipps');
const { getChannel } = require('../src/services/channels');

test('KIPPS_AUTH_PREFIX supports raw (default/none), Bearer, Api-Key, and Token', () => {
  assert.equal(buildAuthHeaders({ apiKey: 'k1', authPrefix: '' }).Authorization, 'k1');
  assert.equal(buildAuthHeaders({ apiKey: 'k1', authPrefix: 'none' }).Authorization, 'k1');
  assert.equal(buildAuthHeaders({ apiKey: 'k1', authPrefix: 'Bearer' }).Authorization, 'Bearer k1');
  assert.equal(buildAuthHeaders({ apiKey: 'k1', authPrefix: 'bearer' }).Authorization, 'Bearer k1');
  assert.equal(buildAuthHeaders({ apiKey: 'k1', authPrefix: 'Api-Key' }).Authorization, 'Api-Key k1');
  assert.equal(buildAuthHeaders({ apiKey: 'k1', authPrefix: 'api-key' }).Authorization, 'Api-Key k1');
  assert.equal(buildAuthHeaders({ apiKey: 'k1', authPrefix: 'Token' }).Authorization, 'Token k1');
  assert.equal(buildAuthHeaders({ apiKey: 'k1', authPrefix: 'token' }).Authorization, 'Token k1');
  assert.equal(buildAuthHeaders({ apiKey: 'k1', authPrefix: 'none', orgId: 'org-1' })['X-Organization-ID'], 'org-1');
});

test('voice and whatsapp channels share identical interface and respect MOCK_CALLS', async () => {
  const callLogs = [];
  const db = {
    async query(sql, params) {
      callLogs.push({ sql, params });
      return { insertId: callLogs.length };
    },
  };
  const httpCalls = [];
  const http = {
    async post(url, body, opts) {
      httpCalls.push({ url, body, opts });
      return { data: { id: 'ext-123' } };
    },
  };

  const baseCfg = {
    mockCalls: true,
    kipps: {
      baseUrl: 'https://backend.kipps.ai',
      apiKey: 'fake-key',
      authPrefix: 'none',
      orgId: '',
      outboundCampaignUuid: 'camp-1',
      whatsappAgentUuid: 'wa-agent-1',
      whatsappNumber: '',
    },
  };

  const kippsMock = createKippsClient({ http, cfg: baseCfg });
  const voiceMock = getChannel('voice', { kipps: kippsMock, db });
  const waMock = getChannel('whatsapp', { kipps: kippsMock, db });

  for (const method of [
    'sendNotification',
    'notifyTechnicianAssigned',
    'sendReminder',
    'notifyEscalation',
    'notifyRepeatFault',
    'askResidentConfirmation',
    'askResidentRating',
  ]) {
    assert.equal(typeof voiceMock[method], 'function');
    assert.equal(typeof waMock[method], 'function');
  }

  const sampleTicket = { id: 42, category: 'electrical', priority: 'urgent', location: 'Block A, Room 214', description: 'fan broken' };
  const sampleTech = { name: 'Ramesh', phone: '+919829100001' };

  const vRes = await voiceMock.notifyTechnicianAssigned({ ticket: sampleTicket, technician: sampleTech });
  assert.equal(vRes.ok, true);
  assert.equal(vRes.mocked, true);
  assert.equal(vRes.channel, 'voice');

  const wRes = await waMock.notifyTechnicianAssigned({ ticket: sampleTicket, technician: sampleTech });
  assert.equal(wRes.ok, true);
  assert.equal(wRes.mocked, true);
  assert.equal(wRes.channel, 'whatsapp');

  assert.equal(httpCalls.length, 0); // MOCK_CALLS=true never hits network
  assert.equal(callLogs.length, 2);

  // Now MOCK_CALLS=false hits real endpoints
  const liveCfg = { ...baseCfg, mockCalls: false };
  const kippsLive = createKippsClient({ http, cfg: liveCfg });
  const waLive = getChannel('whatsapp', { kipps: kippsLive, db });
  const wLiveRes = await waLive.notifyTechnicianAssigned({ ticket: sampleTicket, technician: sampleTech });
  assert.equal(wLiveRes.ok, true);
  assert.equal(wLiveRes.mocked, false);
  assert.equal(httpCalls[0].url, 'https://backend.kipps.ai/integrations/external/whatsapp/send-template/');
  assert.equal(httpCalls[0].opts.headers.Authorization, 'fake-key');
});

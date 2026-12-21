const { config } = require('../../config');
const { createVoiceChannel } = require('./voice');
const { createWhatsAppChannel } = require('./whatsapp');

function getChannel(channelName = config.activeChannel, deps = {}) {
  const normalized = String(channelName || 'voice').trim().toLowerCase();
  if (normalized === 'whatsapp') {
    return createWhatsAppChannel(deps);
  }
  return createVoiceChannel(deps);
}

module.exports = {
  getChannel,
  createVoiceChannel,
  createWhatsAppChannel,
};

const { createApp } = require('./app');
const { config } = require('./config');
const scheduler = require('./services/scheduler');

const app = createApp();

app.listen(config.port, () => {
  console.log(
    `FixMate listening on http://localhost:${config.port} (env=${config.nodeEnv}, demoMode=${config.demoMode}, mockCalls=${config.mockCalls}, channel=${config.activeChannel})`
  );
  if (config.nodeEnv !== 'test') {
    scheduler.start();
  }
});

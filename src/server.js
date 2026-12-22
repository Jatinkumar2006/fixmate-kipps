const { createApp } = require('./app');
const { config } = require('./config');
const scheduler = require('./services/scheduler');
const { runSafeMigrations } = require('./services/migrate');

const app = createApp();

async function boot() {
  if (config.nodeEnv !== 'test') {
    try {
      const mig = await runSafeMigrations();
      if (mig.added.length > 0) {
        console.log(`[MIGRATE] Added columns: ${mig.added.join(', ')}`);
      }
    } catch (err) {
      console.error(`[MIGRATE WARN] Startup migration skipped: ${err.code || err.message}`);
    }
  }

  app.listen(config.port, () => {
    console.log(
      `FixMate listening on http://localhost:${config.port} (env=${config.nodeEnv}, demoMode=${config.demoMode}, mockCalls=${config.mockCalls}, channel=${config.activeChannel})`
    );
    if (config.nodeEnv !== 'test') {
      scheduler.start();
    }
  });
}

boot();

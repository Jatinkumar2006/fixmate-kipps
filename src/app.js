const path = require('path');
const express = require('express');
const helmet = require('helmet');
const session = require('express-session');
const { config } = require('./config');
const { apiLimiter } = require('./middleware/rateLimit');
const { checkSameOrigin } = require('./middleware/auth');
const { notFoundHandler, errorHandler } = require('./middleware/errors');

const healthRoutes = require('./routes/health');
const authRoutes = require('./routes/auth');
const registerRoutes = require('./routes/register');
const adminRoutes = require('./routes/admin');
const agentRoutes = require('./routes/agent');

function createApp() {
  const app = express();

  app.set('trust proxy', 1);

  // Security headers (allow local static scripts/styles only)
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:'],
          connectSrc: ["'self'"],
          objectSrc: ["'none'"],
          frameAncestors: ["'none'"],
        },
      },
    })
  );

  // Body parsers with strict size limits
  app.use(express.json({ limit: '2mb' }));
  app.use(express.text({ type: 'text/csv', limit: '2mb' }));
  app.use(express.urlencoded({ extended: false, limit: '256kb' }));

  // Session cookie (httpOnly, SameSite=Lax, Secure in production)
  app.use(
    session({
      name: 'fixmate.sid',
      secret: config.security.sessionSecret,
      resave: false,
      saveUninitialized: false,
      cookie: {
        httpOnly: true,
        sameSite: 'lax',
        secure: config.nodeEnv === 'production',
        maxAge: 8 * 60 * 60 * 1000, // 8 hours
      },
    })
  );

  app.use(checkSameOrigin);
  app.use('/api', apiLimiter);

  // Health endpoint (at root /health as required)
  app.use(healthRoutes);

  // API routes
  app.use('/api/auth', authRoutes);
  app.use('/api', registerRoutes);
  app.use('/api/admin', adminRoutes);
  app.use('/api/agent', agentRoutes);

  // Static portal assets
  const publicDir = path.resolve(__dirname, '..', 'public');
  app.use('/assets', express.static(path.join(publicDir, 'assets'), { maxAge: '7d' }));
  app.use('/public', express.static(publicDir));

  // Page routes
  app.get('/', (req, res) => res.redirect('/register'));
  app.get('/register', (req, res) => res.sendFile(path.join(publicDir, 'register.html')));
  app.get('/admin', (req, res) => res.sendFile(path.join(publicDir, 'admin.html')));

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

module.exports = { createApp };

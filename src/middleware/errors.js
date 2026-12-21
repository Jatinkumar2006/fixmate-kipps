/**
 * Safe Express error handler: never leaks SQL, stack traces, or secrets.
 */

class AppError extends Error {
  constructor(status, message, code = null) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function notFoundHandler(req, res) {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ error: 'Endpoint not found' });
  }
  return res.status(404).send('Not Found');
}

// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  const status = err instanceof AppError ? err.status : (err.status || err.statusCode || 500);

  if (err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Payload too large' });
  }
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Invalid request body syntax' });
  }

  // Known safe AppErrors
  if (err instanceof AppError) {
    const body = { error: err.message };
    if (err.code) body.code = err.code;
    return res.status(status).json(body);
  }

  // Map common MySQL errors without leaking SQL/table details
  if (err.code === 'ER_DUP_ENTRY') {
    return res.status(409).json({ error: 'Record already exists' });
  }

  // Log only safe error summary server-side (never req.body or headers/secrets)
  console.error(`[ERROR] ${req.method} ${req.path} -> ${status}: ${err.code || err.name || 'Error'}`);
  if (process.env.NODE_ENV === 'development' && status >= 500) {
    console.error(err.message);
  }

  return res.status(status >= 400 && status < 600 ? status : 500).json({
    error: status >= 500 ? 'Internal server error' : 'Request failed',
  });
}

module.exports = { AppError, notFoundHandler, errorHandler };

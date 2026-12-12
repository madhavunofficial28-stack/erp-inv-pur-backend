/**
 * Centralized Express error handler so controllers stay clean and thin.
 */
function errorHandler(err, req, res, next) {
  const status = err.statusCode || 500;
  if (status >= 500) {
    console.error(`[API_ERROR] ${req.method} ${req.originalUrl}:`, err);
  }
  const payload = {
    success: false,
    message: err.message || 'Internal server error.',
  };
  if (err.extra && typeof err.extra === 'object') {
    Object.assign(payload, err.extra);
  }
  return res.status(status).json(payload);
}

/**
 * Helper to create typed HTTP errors inside Services.
 */
function createHttpError(statusCode, message, extra = null) {
  const err = new Error(message);
  err.statusCode = statusCode;
  if (extra) err.extra = extra;
  return err;
}

module.exports = { errorHandler, createHttpError };

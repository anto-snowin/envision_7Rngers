/**
 * Per-request deadline.
 *
 * A guard against the one failure mode a client cannot recover from on its own:
 * a handler that never responds. The client has its own abort timer, but
 * relying on that alone leaves the server holding a socket and a database
 * connection for a request nobody is waiting for any more.
 */
const env = require('../config/env');
const logger = require('../utils/logger');

/**
 * @param {number} [ms] deadline in milliseconds
 */
function requestTimeout(ms = env.REQUEST_TIMEOUT_MS) {
  return (req, res, next) => {
    // An aborted or already-finished response must not be written to.
    const timer = setTimeout(() => {
      if (res.headersSent || res.writableEnded) return;

      logger.error(`Request timed out after ${ms}ms: ${req.method} ${req.originalUrl}`);

      res.status(503).json({
        success: false,
        error: {
          message: 'The server took too long to respond. Please try again.',
          status: 503,
        },
      });
    }, ms);

    // 'close' covers both a completed response and a client that gave up.
    res.on('close', () => clearTimeout(timer));
    res.on('finish', () => clearTimeout(timer));

    return next();
  };
}

module.exports = { requestTimeout };

/**
 * Reject database-backed requests quickly while the database is unreachable.
 *
 * Without this, a request arriving before the connection is up sits buffered
 * inside Mongoose until a timeout expires, and the caller sees a hang rather
 * than an error. A hang is the worst outcome of the three: the browser cannot
 * tell it from a slow network, so a form spinner runs until the user gives up.
 *
 * `/api/health` is deliberately *not* behind this — it is the endpoint whose
 * whole job is to report that the database is down.
 */
const { isDatabaseReady, databaseState } = require('../config/db');
const ApiError = require('../utils/ApiError');

function requireDatabase(_req, _res, next) {
  if (isDatabaseReady()) return next();

  return next(
    new ApiError(503, 'The service is still starting up. Please try again in a few seconds.', {
      database: databaseState(),
    })
  );
}

module.exports = { requireDatabase };

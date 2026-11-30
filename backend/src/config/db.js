/**
 * MongoDB Atlas connection handling.
 *
 * The connection is managed so that a database that is slow or briefly
 * unavailable does not take the whole service down with it. Three things make
 * that work, and they only work together:
 *
 *  - The HTTP server binds its port before this is called (see `server.js`), so
 *    a slow Atlas handshake cannot stop the platform seeing the service as live.
 *  - Connection attempts retry with backoff, forever, instead of exiting the
 *    process on the first failure.
 *  - Requests that need the database are rejected quickly with a 503 while it
 *    is down (see `database.middleware.js`) rather than hanging.
 */
const mongoose = require('mongoose');
const env = require('./env');
const logger = require('../utils/logger');

// Fail queries that reference undeclared schema paths instead of silently
// returning every document.
mongoose.set('strictQuery', true);

/**
 * Cap how long a query may sit buffered waiting for a connection.
 *
 * Mongoose's default is 10 seconds, which is long enough that a request looks
 * hung to the caller. The 503 guard means a request should rarely get here at
 * all; this bounds the window where a connection drops mid-request.
 */
mongoose.set('bufferTimeoutMS', env.DB_BUFFER_TIMEOUT_MS);

let listenersBound = false;
let connectPromise = null;
let retryTimer = null;
let attempts = 0;
let hasEverConnected = false;

/**
 * Bind connection event logging exactly once.
 *
 * `connectDatabase` can be called repeatedly by the retry loop, and binding
 * these per call would leak listeners until Node warns about it.
 */
function bindListeners() {
  if (listenersBound) return;
  listenersBound = true;

  mongoose.connection.on('connected', () => {
    hasEverConnected = true;
    logger.info('MongoDB connected');
  });

  mongoose.connection.on('reconnected', () => logger.info('MongoDB reconnected'));

  // The driver emits this when server selection gives up, including on a first
  // attempt that never succeeded — where "disconnected" would be misleading and
  // the retry line that follows already explains what happened.
  mongoose.connection.on('disconnected', () => {
    if (hasEverConnected) logger.warn('MongoDB disconnected');
  });

  // The driver retries internally on most errors, so this is informational.
  // Without a listener, a connection error would surface as an unhandled
  // 'error' event and take the process down.
  mongoose.connection.on('error', (err) => logger.error('MongoDB error:', err.message));
}

/** True when a query issued right now would reach the database. */
function isDatabaseReady() {
  return mongoose.connection.readyState === 1;
}

/** Human-readable connection state, for the health endpoint. */
function databaseState() {
  return ['disconnected', 'connected', 'connecting', 'disconnecting'][
    mongoose.connection.readyState
  ] || 'unknown';
}

/**
 * Open the shared Mongoose connection. Resolves once connected.
 *
 * Concurrent callers share one attempt rather than opening several.
 */
async function connectDatabase(uri = env.MONGODB_URI) {
  bindListeners();

  if (isDatabaseReady()) return mongoose.connection;
  if (connectPromise) return connectPromise;

  connectPromise = mongoose
    .connect(uri, {
      // Bounded so a failure is reported in seconds rather than tens of them.
      serverSelectionTimeoutMS: env.DB_SERVER_SELECTION_TIMEOUT_MS,
      socketTimeoutMS: env.DB_SOCKET_TIMEOUT_MS,
      /**
       * Index builds. These are not optional for correctness here: the unique
       * indexes on `patients.email` and `patients.phone` are *partial*, and
       * without them a second patient with no email address collides with the
       * first on a null value and cannot be created at all.
       *
       * Left on in production because the collections are small. For a large
       * deployment, turn it off and run `syncIndexes()` as a release step
       * instead, so a deploy is not blocked behind an index build.
       */
      autoIndex: env.DB_AUTO_INDEX,
      maxPoolSize: env.DB_MAX_POOL_SIZE,
    })
    .then((result) => {
      attempts = 0;
      return result.connection;
    })
    .finally(() => {
      // Clear either way: a rejected promise must not be cached, or every later
      // caller would get the same stale failure.
      connectPromise = null;
    });

  return connectPromise;
}

/**
 * Connect, and keep retrying with backoff until it succeeds.
 *
 * Deliberately never rejects. An unreachable database at boot is usually
 * transient — a cold Atlas cluster, DNS still propagating, a Render instance
 * that started before the network was ready — and exiting turns a 20-second
 * wait into a failed deploy. Meanwhile `/api/health` reports `degraded`, so
 * the platform knows not to send traffic yet.
 */
function connectWithRetry(uri = env.MONGODB_URI) {
  const attempt = async () => {
    attempts += 1;
    try {
      await connectDatabase(uri);
      logger.info('Database ready');
    } catch (err) {
      // Exponential backoff, capped, so a long outage does not hammer Atlas.
      const delay = Math.min(
        env.DB_RETRY_MAX_DELAY_MS,
        env.DB_RETRY_BASE_DELAY_MS * 2 ** (attempts - 1)
      );

      logger.error(
        `MongoDB connection attempt ${attempts} failed (${err.message}); retrying in ${Math.round(delay / 1000)}s`
      );

      retryTimer = setTimeout(attempt, delay);
      // Do not hold the event loop open on shutdown.
      if (retryTimer.unref) retryTimer.unref();
    }
  };

  void attempt();
}

/** Close the connection cleanly (used on shutdown and in tests). */
async function disconnectDatabase() {
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  if (mongoose.connection.readyState === 0) return;
  await mongoose.connection.close();
}

module.exports = {
  connectDatabase,
  connectWithRetry,
  disconnectDatabase,
  isDatabaseReady,
  databaseState,
};

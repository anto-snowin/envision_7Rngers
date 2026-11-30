/**
 * Process entry point: start HTTP + Socket.IO, connect to MongoDB, begin the
 * presence sweep, and shut all of it down cleanly on a signal.
 */
const http = require('http');

const app = require('./app');
const { connectWithRetry, disconnectDatabase, isDatabaseReady } = require('./config/db');
const { initSockets } = require('./sockets');
const { startPresenceSweep, stopPresenceSweep } = require('./services/presence.service');
const env = require('./config/env');
const logger = require('./utils/logger');

const server = http.createServer(app);
let io = null;

/**
 * Socket-level deadlines.
 *
 * `requestTimeout` is the backstop for a client that opens a connection and
 * then stalls — without it such a socket is held until the OS gives up.
 * `headersTimeout` must exceed it, or Node closes the connection on the header
 * deadline before the request deadline can produce a proper response.
 */
server.requestTimeout = env.REQUEST_TIMEOUT_MS + 10_000;
server.headersTimeout = env.REQUEST_TIMEOUT_MS + 15_000;
// Comfortably above the 60s most proxies use, so the proxy closes idle
// connections rather than racing us and producing spurious 502s.
server.keepAliveTimeout = 65_000;

function start() {
  /**
   * Listen first, connect second.
   *
   * The previous order — await the database, then bind the port — meant a slow
   * Atlas handshake stopped the port ever being bound, and the platform marked
   * the deploy as failed for not coming up. Worse, a single connection failure
   * exited the process, turning a transient blip into a failed release.
   *
   * Binding first means the instance is immediately reachable, `/api/health`
   * can honestly answer "degraded" until the database is ready, and
   * database-backed routes return a fast 503 in the meantime instead of hanging.
   */
  server.listen(env.PORT, () => {
    logger.info(`API listening on port ${env.PORT} (${env.NODE_ENV})`);
    logger.info(`Allowed origins: ${env.CORS_ORIGINS.join(', ') || '(none configured)'}`);
  });

  server.on('error', (err) => {
    // A port clash or a permissions problem is not recoverable, and retrying
    // would just log the same failure forever.
    logger.error(`HTTP server error: ${err.message}`);
    process.exit(1);
  });

  io = initSockets(server);

  // Never rejects: it retries with backoff until the database is reachable.
  connectWithRetry();

  // The sweep tolerates a missing database — each run is wrapped — so it can
  // start now rather than being gated behind the connection.
  startPresenceSweep();
}

/**
 * Graceful shutdown: stop accepting connections, close sockets, then release
 * the database handle. In-flight location writes get a chance to finish.
 */
async function shutdown(signal) {
  logger.info(`${signal} received, shutting down`);

  stopPresenceSweep();

  const forceExit = setTimeout(() => {
    logger.error('Shutdown timed out after 10s, forcing exit');
    process.exit(1);
  }, 10000);
  forceExit.unref();

  try {
    if (io) await io.close();
    await new Promise((resolve) => server.close(resolve));
    if (isDatabaseReady()) await disconnectDatabase();
    logger.info('Shutdown complete');
    process.exit(0);
  } catch (err) {
    logger.error('Error during shutdown:', err.message);
    process.exit(1);
  }
}

process.on('SIGTERM', () => shutdown('SIGTERM')); // Render sends this on deploy
process.on('SIGINT', () => shutdown('SIGINT')); // Ctrl-C locally

/**
 * An uncaught exception leaves the process in an unknown state, so it exits and
 * lets the platform start a clean instance.
 *
 * An unhandled *rejection* is only logged. Tearing the service down for one
 * stray promise is the wrong trade here: the common sources are a fire-and-
 * forget write and a transient driver error, and killing a monitoring service
 * mid-shift to punish a logging bug makes the product less safe, not more.
 */
process.on('unhandledRejection', (reason) => {
  logger.error('Unhandled promise rejection:', reason instanceof Error ? reason.message : reason);
});

process.on('uncaughtException', (err) => {
  logger.error('Uncaught exception:', err.message, err.stack);
  shutdown('uncaughtException');
});

start();

module.exports = { server, start, shutdown };

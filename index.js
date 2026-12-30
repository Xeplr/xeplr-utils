const { sendEmail, configureEmail, emailConfigFromEnv, smtpFromEnv, configureFromEnv, checkEmail, missingLibraries } = require('./lib/email');
const { configureLogger, createSession, log, closeSession, getSessionLogs } = require('./lib/logger');
const { generateId, formatDbDateTime, mysqlDateTime } = require('./lib/helpers');
const { respond, sanitizeError } = require('./lib/response');
const cache = require('./lib/cache');
const Queue = require('./lib/queue');
// Which SQL failures are worth trying again — see lib/sql-error.js.
const { classifySqlError, isRetryableSqlError } = require('./lib/sql-error');
const FileUploader = require('./lib/fileUploader');
const FileLinks = require('./lib/fileLinks');
const RateLimiter = require('./lib/rateLimiter');
const SharedBudget = require('./lib/sharedBudget');
const RunStore = require('./lib/runStore');
const RunRegistry = require('./lib/runRegistry');
const { isInternalHost } = require('./lib/hostGuard');
const sms = require('./lib/sms');
const otp = require('./lib/otp');
const totp = require('./lib/totp');
const slack = require('./lib/slack');

module.exports = {
  // Email
  sendEmail,
  configureEmail,
  emailConfigFromEnv,
  smtpFromEnv,
  configureFromEnv,
  checkEmail,
  missingLibraries,

  // Logger client
  configureLogger,
  createSession,
  log,
  closeSession,
  getSessionLogs,

  // Helpers
  generateId,
  formatDbDateTime,
  mysqlDateTime, // alias for backward compat

  // Response helper
  respond,
  sanitizeError,

  // Cache (Redis)
  cache,

  // Queue
  Queue,

  // SQL error classification (retry decisions, and the code a log line carries)
  classifySqlError,
  isRetryableSqlError,

  // File Uploader
  FileUploader,

  // File links: a file handed to another machine by a link that expires; resumable download
  FileLinks,

  // Rate Limiter
  RateLimiter,
  SharedBudget,

  // Runs followed and stopped from any process (see README: Shared runs)
  RunStore,
  RunRegistry,

  // Is a host a user typed actually us? (see README: Host guard)
  isInternalHost,

  // SMS
  sms,

  // OTP (uses sms above for delivery)
  otp,

  // Authenticator-app codes (RFC 6238): no SMS, no Redis
  totp,

  // Slack: post as a bot, list its channels, check its token
  slack
};

// `nodemailer` is an optional peer dep — lazy-loaded so projects that
// don't send email don't have to install it (or its transitive deps).
let _nodemailer = null;
function loadNodemailer() {
  if (_nodemailer) return _nodemailer;
  try { _nodemailer = require('nodemailer'); return _nodemailer; }
  catch (e) {
    var err = new Error(
      "@xeplr/utils/lib/email: 'nodemailer' is not installed. Run `npm install nodemailer` " +
      "in your project. It's an optional peer dependency — only required if you send email."
    );
    err.cause = e;
    throw err;
  }
}

const fs = require('fs');
const path = require('path');

let _config = null;
let _queue = null;
let _deadLetterQueue = null;

/**
 * Configure the email service.
 * @param {object} config
 * @param {string} config.provider - 'smtp' | 'aws' | 'azure' | 'brevo'
 * @param {object} [config.smtp] - { host, port, user, pass, from, secure }
 * @param {object} [config.aws] - { region, accessKeyId, secretAccessKey, from }
 * @param {object} [config.azure] - { connectionString, from }
 * @param {object} [config.brevo] - { apiKey, fromEmail, fromName }
 * @param {boolean} [config.useQueue=false] - Queue emails with retry instead of sending immediately
 * @param {number} [config.maxRetries=3] - Max retry attempts per email
 * @param {number} [config.retryIntervalInSeconds=60] - Seconds between retry attempts
 * @param {string} [config.store='memory'] - Queue store: 'memory' or 'redis'
 * @param {string} [config.redisKey='xeplr:queue:email'] - Redis key for email queue
 */
function configureEmail(config) {
  _config = config;

  if (config.useQueue) {
    var Queue = require('./queue');
    var maxRetries = config.maxRetries || 3;
    var storeType = config.store || 'memory';

    _deadLetterQueue = new Queue({
      store: storeType,
      redisKey: config.deadLetterKey || 'xeplr:queue:email:dead',
      autoIntervalInSeconds: 0,
      maxEmptyTicks: 0
    });

    _queue = new Queue({
      store: storeType,
      redisKey: config.redisKey || 'xeplr:queue:email',
      autoIntervalInSeconds: config.retryIntervalInSeconds || 60,
      maxEmptyTicks: 0,
      action: async function(item) {
        try {
          await _sendDirect(item.to, item.subject, item.html, item.cc, item.attachments, item.extra);
        } catch (err) {
          var attempt = (item._retries || 0) + 1;
          if (attempt < maxRetries) {
            console.error('[xeplr-email] send failed (attempt ' + attempt + '/' + maxRetries + '): ' + err.message + ' — will retry');
            _queue.addToQueue({ to: item.to, subject: item.subject, html: item.html, cc: item.cc, attachments: item.attachments, extra: item.extra, _retries: attempt });
          } else {
            console.error('[xeplr-email] send failed after ' + maxRetries + ' attempts, moved to dead letter queue');
            _deadLetterQueue.addToQueue({ to: item.to, subject: item.subject, html: item.html, cc: item.cc, attachments: item.attachments, extra: item.extra, error: err.message, failedAt: new Date().toISOString() });
          }
        }
      }
    });
  }
}

function getConfig() {
  if (_config) return _config;

  // Fall back to environment variables
  const provider = (process.env.EMAIL_PROVIDER || 'smtp').toLowerCase();
  return {
    provider,
    smtp: {
      host: process.env.SMTP_HOST,
      port: parseInt(process.env.SMTP_PORT) || 587,
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
      from: process.env.SMTP_FROM
    },
    aws: {
      region: process.env.AWS_REGION,
      accessKeyId: process.env.AWS_ACCESS_KEY_ID,
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
      from: process.env.AWS_SES_FROM
    },
    azure: {
      connectionString: process.env.AZURE_COMMUNICATION_CONNECTION_STRING,
      from: process.env.AZURE_EMAIL_FROM
    },
    brevo: {
      apiKey: process.env.BREVO_API_KEY,
      fromEmail: process.env.BREVO_FROM_EMAIL,
      fromName: process.env.BREVO_FROM_NAME || 'App'
    }
  };
}

function buildAttachments(attachments) {
  if (!attachments || !attachments.length) return [];
  return attachments.map(function(filePath) {
    return {
      filename: path.basename(filePath),
      content: fs.readFileSync(filePath)
    };
  });
}

// The nodemailer transport options for an SMTP config — one place, so the
// startup check (checkEmail) connects exactly the way a real send does.
function smtpTransportOptions(cfg) {
  cfg = cfg || {};
  var port = _num(cfg.port, 587);
  // 465 is implicit TLS from the first byte; 587 and 25 start in the clear and
  // negotiate STARTTLS. A hardcoded false made every 465 relay fail on the
  // handshake, so infer from the port unless it is stated.
  var secure = cfg.secure === undefined || cfg.secure === null ? port === 465 : !!cfg.secure;

  // Everything the caller set is forwarded; everything it did not is absent,
  // so nodemailer's defaults stand. Same shape as the email-send action's
  // connection object, so one SMTP server is described identically whether it
  // is configured on a workflow step or in this install's env.
  var transport = _compact({
    host: cfg.host,
    port: port,
    secure: secure,
    requireTLS: cfg.requireTLS,
    ignoreTLS: cfg.ignoreTLS,
    name: cfg.name,
    authMethod: cfg.authMethod,
    connectionTimeout: cfg.connectionTimeout,
    greetingTimeout: cfg.greetingTimeout,
    socketTimeout: cfg.socketTimeout,
    pool: cfg.pool,
    maxConnections: cfg.maxConnections,
    maxMessages: cfg.maxMessages,
    logger: cfg.debug ? undefined : false,
    debug: cfg.debug,
    tls: cfg.tls && Object.keys(cfg.tls).length ? cfg.tls : undefined
  });
  if (cfg.user || cfg.pass) transport.auth = _compact({ user: cfg.user, pass: cfg.pass });

  // Unrecognised options last, so a server that needs something this library
  // does not name is still reachable without editing this library. `tls` is
  // merged a level deeper instead of replaced — SMTP_TLS_* and a tls block in
  // SMTP_OPTIONS are both ways of saying the same thing, and dropping one
  // because the other was set would be a silent downgrade.
  if (cfg.options) {
    var extraTls = cfg.options.tls;
    Object.keys(cfg.options).forEach(function (k) {
      if (k !== 'tls') transport[k] = cfg.options[k];
    });
    if (extraTls) transport.tls = Object.assign({}, transport.tls, extraTls);
  }

  return transport;
}

// ── text part and headers (sendEmail's sixth argument) ────────────────────
// Only headers that say something ABOUT the mail. One that decides where it
// goes or who it is from (To, Bcc, From, Sender) is refused: a value that
// reached here from a template or a workflow must never re-address a mail.
var HEADERS_ALLOWED = ['list-unsubscribe', 'list-unsubscribe-post', 'list-id', 'reply-to', 'references', 'in-reply-to', 'precedence', 'auto-submitted'];

function cleanExtra(extra) {
  if (!extra) return null;
  var out = {};
  if (extra.text !== undefined && extra.text !== null && extra.text !== '') out.text = String(extra.text);
  if (extra.headers) {
    var h = {};
    Object.keys(extra.headers).forEach(function(name) {
      var lower = name.toLowerCase();
      if (!/^[A-Za-z0-9-]+$/.test(name) || (lower.indexOf('x-') !== 0 && HEADERS_ALLOWED.indexOf(lower) === -1)) {
        throw new Error('sendEmail: the header "' + name + '" cannot be set here (only X-… and ' + HEADERS_ALLOWED.join(', ') + ').');
      }
      var value = String(extra.headers[name]);
      if (/[\r\n]/.test(value)) throw new Error('sendEmail: the header "' + name + '" has a line break in its value.');
      h[name] = value;
    });
    if (Object.keys(h).length) out.headers = h;
  }
  return Object.keys(out).length ? out : null;
}

function hasHeaders(extra) { return Boolean(extra && extra.headers && Object.keys(extra.headers).length); }

function withExtra(mailOptions, extra) {
  if (extra && extra.text) mailOptions.text = extra.text;
  if (hasHeaders(extra)) mailOptions.headers = Object.assign({}, extra.headers);
  return mailOptions;
}

async function sendViaSMTP(to, subject, html, cc, attachments, extra) {
  var cfg = getConfig().smtp || {};
  var transporter = loadNodemailer().createTransport(smtpTransportOptions(cfg));

  var mailOptions = withExtra({ from: cfg.from, to, subject, html }, extra);
  if (cc && cc.length) mailOptions.cc = cc;
  if (attachments && attachments.length) mailOptions.attachments = buildAttachments(attachments);

  try {
    await transporter.sendMail(mailOptions);
  } finally {
    // A pooled transport holds sockets open and would keep the process alive.
    if (typeof transporter.close === 'function') transporter.close();
  }
}

/** A provider's settings, or a refusal that names what is missing (never "undefined.region"). */
function providerSettings(provider, keys, names) {
  var cfg = getConfig()[provider] || getConfigFromEnvFallback()[provider] || {};
  var missing = keys.filter(function(k) { return !cfg[k]; });
  if (missing.length) {
    var err = new Error('Email is set to ' + provider + ' but ' + missing.map(function(k) { return names[k]; }).join(', ') + (missing.length === 1 ? ' is' : ' are') + ' not set');
    err.code = 'EMAIL_NOT_SET_UP';
    throw err;
  }
  return cfg;
}

async function sendViaAWS(to, subject, html, cc, attachments, extra) {
  var cfg = providerSettings('aws', ['region', 'accessKeyId', 'secretAccessKey', 'from'],
    { region: 'AWS_REGION', accessKeyId: 'AWS_ACCESS_KEY_ID', secretAccessKey: 'AWS_SECRET_ACCESS_KEY', from: 'AWS_SES_FROM' });

  // If there are attachments or cc, use SESv2 with raw email via nodemailer
  if ((attachments && attachments.length) || (cc && cc.length) || hasHeaders(extra)) {
    var { SESv2Client, SendEmailCommand } = require('@aws-sdk/client-sesv2');
    var transporter = loadNodemailer().createTransport({ streamTransport: true });

    var mailOptions = withExtra({ from: cfg.from, to, subject, html }, extra);
    if (cc && cc.length) mailOptions.cc = cc;
    if (attachments && attachments.length) mailOptions.attachments = buildAttachments(attachments);

    var info = await transporter.sendMail(mailOptions);
    var rawMessage = await streamToBuffer(info.message);

    var client = new SESv2Client({
      region: cfg.region,
      credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey }
    });

    await client.send(new SendEmailCommand({
      Content: { Raw: { Data: rawMessage } }
    }));
    return;
  }

  var { SESClient, SendEmailCommand: SimpleSendCommand } = require('@aws-sdk/client-ses');

  var client = new SESClient({
    region: cfg.region,
    credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey }
  });

  var command = new SimpleSendCommand({
    Source: cfg.from,
    Destination: { ToAddresses: to },
    Message: {
      Subject: { Data: subject },
      Body: extra && extra.text ? { Html: { Data: html }, Text: { Data: extra.text } } : { Html: { Data: html } }
    }
  });

  await client.send(command);
}

async function sendViaAzure(to, subject, html, cc, attachments, extra) {
  var cfg = providerSettings('azure', ['connectionString', 'from'],
    { connectionString: 'AZURE_COMMUNICATION_CONNECTION_STRING', from: 'AZURE_EMAIL_FROM' });
  var { EmailClient } = require('@azure/communication-email');

  var message = {
    senderAddress: cfg.from,
    content: extra && extra.text ? { subject, html, plainText: extra.text } : { subject, html },
    recipients: {
      to: to.map(function(addr) { return { address: addr }; })
    }
  };

  if (cc && cc.length) {
    message.recipients.cc = cc.map(function(addr) { return { address: addr }; });
  }

  if (attachments && attachments.length) {
    message.attachments = attachments.map(function(filePath) {
      return {
        name: path.basename(filePath),
        contentType: 'application/octet-stream',
        contentInBase64: fs.readFileSync(filePath).toString('base64')
      };
    });
  }

  if (hasHeaders(extra)) message.headers = Object.assign({}, extra.headers);

  var client = new EmailClient(cfg.connectionString);
  var poller = await client.beginSend(message);
  await poller.pollUntilDone();
}

async function sendViaBrevo(to, subject, html, cc, attachments, extra) {
  var cfg = getConfig().brevo;

  var payload = {
    sender: { name: cfg.fromName, email: cfg.fromEmail },
    to: to.map(function(addr) { return { email: addr }; }),
    subject,
    htmlContent: html
  };
  if (extra && extra.text) payload.textContent = extra.text;
  if (hasHeaders(extra)) payload.headers = Object.assign({}, extra.headers);

  if (cc && cc.length) {
    payload.cc = cc.map(function(addr) { return { email: addr }; });
  }

  if (attachments && attachments.length) {
    payload.attachment = attachments.map(function(filePath) {
      return {
        name: path.basename(filePath),
        content: fs.readFileSync(filePath).toString('base64')
      };
    });
  }

  var res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      'accept': 'application/json',
      'content-type': 'application/json',
      'api-key': cfg.apiKey
    },
    body: JSON.stringify(payload)
  });

  if (!res.ok) {
    var err = await res.json();
    throw new Error('Brevo email failed: ' + (err.message || JSON.stringify(err)));
  }
}

/**
 * Send an email directly (no queue).
 */
async function _sendDirect(to, subject, html, cc, attachments, extra) {
  to = Array.isArray(to) ? to : [to];
  var provider = getConfig().provider;

  switch (provider) {
    case 'smtp':
      return sendViaSMTP(to, subject, html, cc, attachments, extra);
    case 'aws':
      return sendViaAWS(to, subject, html, cc, attachments, extra);
    case 'azure':
      return sendViaAzure(to, subject, html, cc, attachments, extra);
    case 'brevo':
      return sendViaBrevo(to, subject, html, cc, attachments, extra);
    default:
      throw new Error('Unknown email provider: ' + provider);
  }
}

/**
 * Send an email. If useQueue is enabled, queues with retry. Otherwise sends directly.
 * @param {string|string[]} to - Recipient emails
 * @param {string} subject - Email subject
 * @param {string} html - HTML body
 * @param {string[]} [cc] - CC recipients
 * @param {string[]} [attachments] - File paths to attach
 * @param {object} [extra] - { text, headers }: a plain-text part, and mail
 *   headers such as List-Unsubscribe. Header names must be X-… or one of
 *   HEADERS_ALLOWED: a header that decides delivery (From, To, Bcc) is never
 *   taken from here.
 */
async function sendEmail(to, subject, html, cc, attachments, extra) {
  extra = cleanExtra(extra);
  if (_queue) {
    _queue.addToQueue({ to: Array.isArray(to) ? to : [to], subject, html, cc, attachments, extra, _retries: 0 });
    return;
  }
  return _sendDirect(to, subject, html, cc, attachments, extra);
}

function streamToBuffer(stream) {
  return new Promise(function(resolve, reject) {
    var chunks = [];
    stream.on('data', function(chunk) { chunks.push(chunk); });
    stream.on('end', function() { resolve(Buffer.concat(chunks)); });
    stream.on('error', reject);
  });
}

/**
 * Get the dead letter queue (failed emails after max retries).
 * Returns null if queue is not enabled.
 */
function getDeadLetterQueue() {
  return _deadLetterQueue;
}

/**
 * Replay all dead letter emails back through the main queue.
 * Drains the dead letter queue and re-sends each item.
 * @returns {Promise<number>} Number of emails replayed
 */
async function replayDeadLetters() {
  if (!_deadLetterQueue) return 0;
  var items = await _deadLetterQueue.drain();
  for (var i = 0; i < items.length; i++) {
    var item = items[i];
    await sendEmail(item.to, item.subject, item.html, item.cc, item.attachments, item.extra);
  }
  return items.length;
}

// ── SMTP from env ───────────────────────────────────────────────────────
//
// The same knobs the email-send ACTION already exposes on its connection
// object (see @xeplr/actions lib/drivers/email/smtp.js), read from env instead
// of from a workflow step. Kept deliberately open-ended rather than curated
// per provider: "which SMTP server is this" is not a question this library can
// answer, and every provider-specific list eventually meets a server that
// needs one more option. Anything left unset is left OUT of the transport, so
// nodemailer's own defaults apply.

function _num(v, fallback) {
  if (v === undefined || v === null || v === '') return fallback;
  var n = Number(v);
  return isFinite(n) ? n : fallback;
}

function _bool(v, fallback) {
  if (v === undefined || v === null || v === '') return fallback;
  var t = String(v).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].indexOf(t) !== -1) return true;
  if (['0', 'false', 'no', 'off'].indexOf(t) !== -1) return false;
  return fallback;
}

function _compact(obj) {
  var out = {};
  Object.keys(obj || {}).forEach(function (k) {
    if (obj[k] !== undefined) out[k] = obj[k];
  });
  return out;
}

function smtpFromEnv() {
  var env = process.env;

  var tls = _compact({
    rejectUnauthorized: _bool(env.SMTP_TLS_REJECT_UNAUTHORIZED, undefined),
    servername: env.SMTP_TLS_SERVERNAME || undefined
  });

  return _compact({
    host: env.SMTP_HOST,
    port: _num(env.SMTP_PORT, 587),
    user: env.SMTP_USER,
    pass: env.SMTP_PASS,
    from: env.SMTP_FROM,
    // Undefined unless stated, so sendViaSMTP infers it from the port.
    secure: _bool(env.SMTP_SECURE, undefined),
    requireTLS: _bool(env.SMTP_REQUIRE_TLS, undefined),
    ignoreTLS: _bool(env.SMTP_IGNORE_TLS, undefined),
    name: env.SMTP_NAME || undefined,             // EHLO/HELO — some servers are picky
    authMethod: env.SMTP_AUTH_METHOD || undefined,
    connectionTimeout: _num(env.SMTP_CONNECTION_TIMEOUT, undefined),
    greetingTimeout: _num(env.SMTP_GREETING_TIMEOUT, undefined),
    socketTimeout: _num(env.SMTP_SOCKET_TIMEOUT, undefined),
    pool: _bool(env.SMTP_POOL, undefined),
    maxConnections: _num(env.SMTP_MAX_CONNECTIONS, undefined),
    maxMessages: _num(env.SMTP_MAX_MESSAGES, undefined),
    debug: _bool(env.SMTP_DEBUG, undefined),
    tls: Object.keys(tls).length ? tls : undefined,
    // THE ESCAPE HATCH. Named options cover the common ground; this carries
    // anything a particular server needs that this library has never heard of
    // (dkim, proxy, tls.ciphers, a vendor's own flag). Merged last, so it can
    // also override any of the above.
    options: _smtpOptionsFromEnv(env.SMTP_OPTIONS)
  });
}

// Invalid JSON THROWS rather than being skipped. A typo here would otherwise
// drop the one option the server actually needed and fail later as a refused
// connection or, worse, an unencrypted send that looked fine.
function _smtpOptionsFromEnv(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return undefined;
  var parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error('SMTP_OPTIONS is not valid JSON: ' + err.message +
      ' — expected a JSON object, e.g. {"dkim":{"domainName":"x.com"}}');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('SMTP_OPTIONS must be a JSON OBJECT of nodemailer transport options, got ' +
      (Array.isArray(parsed) ? 'an array' : typeof parsed) + '.');
  }
  return parsed;
}

// Build an email config from env (EMAIL_PROVIDER + provider vars). Pure — returns
// the config or null if no provider is set. The single source for env→email config.
function emailConfigFromEnv() {
  var provider = process.env.EMAIL_PROVIDER;
  if (!provider) return null;

  var config = { provider: provider };
  if (provider === 'brevo') {
    config.brevo = {
      apiKey: process.env.BREVO_API_KEY,
      fromEmail: process.env.BREVO_FROM_EMAIL,
      fromName: process.env.BREVO_FROM_NAME
    };
  } else if (provider === 'smtp') {
    config.smtp = smtpFromEnv();
  } else if (provider === 'aws' || provider === 'azure') {
    // The same settings getConfig() reads from the environment. Left out, a
    // configured aws email had no settings at all: the send read
    // "undefined.region" (bi.xeplr.com, 2026-12-31) while checkEmail, which
    // falls back to the environment, said everything was present.
    config[provider] = getConfigFromEnvFallback()[provider];
  }
  return config;
}

// THE LIBRARY EACH PROVIDER SENDS THROUGH. Optional peers of this package,
// which npm never installs: the app that picks the provider installs them.
// An app that set EMAIL_PROVIDER=aws without them crashed on its first email
// ("Cannot find module '@aws-sdk/client-ses'") and said so only in its log —
// checkEmail() names them at startup instead.
var PROVIDER_LIBRARIES = {
  aws: ['@aws-sdk/client-ses', '@aws-sdk/client-sesv2'],
  azure: ['@azure/communication-email']
};

/** The libraries `provider` sends through that this process cannot load: [] when all are there. */
function missingLibraries(provider, resolve) {
  var find = resolve || require.resolve;
  return (PROVIDER_LIBRARIES[String(provider || '').toLowerCase()] || []).filter(function(name) {
    try { find(name); return false; } catch (e) { return true; }
  });
}

function notInstalled(provider, lacking) {
  return { ok: false, provider: provider,
    detail: lacking.join(' and ') + (lacking.length === 1 ? ' is' : ' are') + ' not installed — add to the app: npm install ' + lacking.join(' ') };
}

/**
 * CAN THIS PROCESS SEND EMAIL? For a startup summary — never throws, never
 * sends a message.
 *
 *   smtp    connects and authenticates (nodemailer verify), within timeoutMs
 *   brevo   asks Brevo whether the API key is valid
 *   aws / azure   checks their settings are present and their library is
 *                 installed (PROVIDER_LIBRARIES; not contacted)
 *
 * @param {object} [options]
 * @param {number} [options.timeoutMs=5000]
 * @returns {Promise<{ ok: boolean, provider: string|null, detail: string }>}
 */
async function checkEmail(options) {
  var timeoutMs = (options && options.timeoutMs) || 5000;
  var cfg = _config || emailConfigFromEnv();
  if (!cfg || !cfg.provider) {
    return { ok: false, provider: null, detail: 'not configured (EMAIL_PROVIDER is not set)' };
  }
  var provider = String(cfg.provider).toLowerCase();
  var env = getConfigFromEnvFallback();

  try {
    if (provider === 'smtp') {
      var smtp = cfg.smtp || env.smtp;
      if (!smtp.host) return { ok: false, provider: provider, detail: 'SMTP_HOST is not set' };
      if (!smtp.from) return { ok: false, provider: provider, detail: 'SMTP_FROM is not set' };
      var transporter = loadNodemailer().createTransport(smtpTransportOptions(smtp));
      try {
        await withTimeout(transporter.verify(), timeoutMs, 'no answer from ' + smtp.host + ' within ' + timeoutMs + 'ms');
      } finally {
        if (typeof transporter.close === 'function') transporter.close();
      }
      return { ok: true, provider: provider, detail: smtp.host + ':' + _num(smtp.port, 587) + ', connected' };
    }

    if (provider === 'brevo') {
      var brevo = cfg.brevo || env.brevo;
      if (!brevo.apiKey) return { ok: false, provider: provider, detail: 'BREVO_API_KEY is not set' };
      if (!brevo.fromEmail) return { ok: false, provider: provider, detail: 'BREVO_FROM_EMAIL is not set' };
      var res = await fetch('https://api.brevo.com/v3/account', {
        headers: { accept: 'application/json', 'api-key': brevo.apiKey },
        signal: AbortSignal.timeout(timeoutMs)
      });
      if (!res.ok) return { ok: false, provider: provider, detail: 'Brevo refused the API key (' + res.status + ')' };
      return { ok: true, provider: provider, detail: 'API key accepted' };
    }

    if (provider === 'aws') {
      var aws = cfg.aws || env.aws;
      var missingAws = ['region', 'accessKeyId', 'secretAccessKey', 'from'].filter(function(k) { return !aws[k]; });
      if (missingAws.length) return { ok: false, provider: provider, detail: 'missing ' + missingAws.join(', ') };
      var lackingAws = missingLibraries(provider);
      if (lackingAws.length) return notInstalled(provider, lackingAws);
      return { ok: true, provider: provider, detail: 'settings present, not contacted' };
    }

    if (provider === 'azure') {
      var azure = cfg.azure || env.azure;
      if (!azure.connectionString || !azure.from) return { ok: false, provider: provider, detail: 'missing connection string or from address' };
      var lackingAzure = missingLibraries(provider);
      if (lackingAzure.length) return notInstalled(provider, lackingAzure);
      return { ok: true, provider: provider, detail: 'settings present, not contacted' };
    }

    return { ok: false, provider: provider, detail: 'unknown provider "' + provider + '" — smtp, brevo, aws or azure' };
  } catch (err) {
    var message = err && err.message ? err.message : String(err);
    // loadNodemailer's sentence is written for a stack trace; a summary line
    // needs the fact and the fix.
    if (/'nodemailer' is not installed/.test(message)) message = 'nodemailer is not installed (npm install nodemailer)';
    return { ok: false, provider: provider, detail: message };
  }
}

function getConfigFromEnvFallback() {
  var saved = _config;
  _config = null;
  try { return getConfig(); } finally { _config = saved; }
}

function withTimeout(promise, ms, message) {
  var timer;
  return Promise.race([
    promise,
    new Promise(function(_, reject) { timer = setTimeout(function() { reject(new Error(message)); }, ms); })
  ]).finally(function() { clearTimeout(timer); });
}

// Configure the email sender straight from env. Returns true if a provider was set.
function configureFromEnv() {
  var config = emailConfigFromEnv();
  if (!config) return false;
  configureEmail(config);
  return true;
}

module.exports = { sendEmail, configureEmail, emailConfigFromEnv, smtpFromEnv, configureFromEnv, checkEmail, missingLibraries, getDeadLetterQueue, replayDeadLetters };

// SLACK — post a message as a Slack bot, list the channels it can post to,
// check its token. Slack's Web API over HTTPS with the bot's token (xoxb-…);
// nothing kept here between calls.
//
//   var slack = require('@xeplr/utils').slack.create({ token: 'xoxb-…' })
//   await slack.post({ channel: 'C0123', text: 'Order 42 delivered', blocks: [...] }, { signal })
//   await slack.channels({ signal })     → [{ id, name, isPrivate, isMember }]
//   await slack.check({ signal })        → { team, botName, botId }
//
// "Slow down" (HTTP 429) is waited out for as long as Slack's Retry-After
// says (up to MAX_WAIT_MS), and a failed connection or a 5xx is tried again
// after 1, 2, 4 s — `retries` times. Any other answer from Slack is final and
// thrown as a SlackError whose message says what to do about it. Every call
// takes a `signal`; stopping it stops the request and any wait.
//
// The bot needs these scopes: chat:write (post where invited), chat:write.public
// (post in any public channel without joining), channels:read and groups:read
// (list public and private channels for the dropdown).

var DEFAULT_ENDPOINT = 'https://slack.com/api';
var DEFAULT_TIMEOUT_MS = 15000;
var DEFAULT_RETRIES = 3;
var MAX_WAIT_MS = 30000;
var MAX_CHANNEL_PAGES = 20;

// Slack's error codes, said as what to do. Anything else is shown as Slack said it.
var SAY = {
  invalid_auth: 'Slack does not accept this bot token. Copy the "Bot User OAuth Token" (xoxb-…) from the Slack app again.',
  not_authed: 'No bot token was given to Slack.',
  account_inactive: 'This Slack bot was removed or its workspace is gone.',
  token_revoked: 'This bot token was revoked in Slack. Reinstall the app and copy the new token.',
  missing_scope: 'The Slack app is missing a permission. Give it chat:write, chat:write.public, channels:read and groups:read, then reinstall it.',
  channel_not_found: 'Slack has no such channel, or it is private and the bot is not in it. Invite the bot: /invite @your-bot.',
  not_in_channel: 'The bot is not in that channel. Invite it there: /invite @your-bot.',
  is_archived: 'That channel is archived.',
  msg_too_long: 'The message is too long for Slack.',
  invalid_blocks: 'Slack refused the message\'s layout.',
  ratelimited: 'Slack asked to slow down for too long.',
  restricted_action: 'Posting in that channel is restricted in this workspace.'
};

function SlackError(code, message, extra) {
  var e = new Error(message || SAY[code] || ('Slack said: ' + code));
  e.name = 'SlackError';
  e.code = code;
  if (extra) Object.keys(extra).forEach(function (k) { e[k] = extra[k]; });
  return e;
}

function wait(ms, signal) {
  return new Promise(function (resolve, reject) {
    if (signal && signal.aborted) return reject(stopped(signal));
    var t = setTimeout(done, ms);
    if (t.unref) t.unref();
    function done() { if (signal) signal.removeEventListener('abort', onAbort); resolve(); }
    function onAbort() { clearTimeout(t); reject(stopped(signal)); }
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

function stopped(signal) {
  var r = signal && signal.reason;
  if (r instanceof Error) return r;
  var e = new Error('Stopped');
  e.name = 'AbortError';
  return e;
}

/**
 * @param token      the bot's token (xoxb-…)
 * @param endpoint   Slack's Web API — tests point it at a local server; production never sets it
 * @param timeoutMs  per request
 * @param retries    tries after the first, for 429 / 5xx / a failed connection
 */
function create(opts) {
  var o = opts || {};
  var token = String(o.token || '').trim();
  if (!token) throw SlackError('not_authed', 'slack.create: pass { token } — the bot\'s token (xoxb-…)');
  var endpoint = String(o.endpoint || DEFAULT_ENDPOINT).replace(/\/+$/, '');
  var timeoutMs = o.timeoutMs || DEFAULT_TIMEOUT_MS;
  var retries = o.retries === undefined ? DEFAULT_RETRIES : o.retries;

  async function once(method, body, signal) {
    var own = new AbortController();
    var t = setTimeout(function () { own.abort(); }, timeoutMs);
    if (t.unref) t.unref();
    var onAbort = function () { own.abort(); };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    try {
      var res = await fetch(endpoint + '/' + method, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8', Authorization: 'Bearer ' + token },
        body: JSON.stringify(body || {}),
        signal: own.signal
      });
      var json = null;
      try { json = await res.json(); } catch (e) { /* not JSON: said below */ }
      return { status: res.status, retryAfter: Number(res.headers.get('retry-after')) || 0, json: json };
    } catch (err) {
      if (signal && signal.aborted) throw stopped(signal);
      if (own.signal.aborted) return { status: 0, failed: 'Slack did not answer within ' + Math.round(timeoutMs / 1000) + ' s' };
      return { status: 0, failed: 'Could not reach Slack: ' + (err.cause && err.cause.code ? err.cause.code : err.message) };
    } finally {
      clearTimeout(t);
      if (signal) signal.removeEventListener('abort', onAbort);
    }
  }

  /** One Web API method, waited out and tried again as the header says. → Slack's JSON (ok: true). */
  async function call(method, body, callOpts) {
    var signal = callOpts && callOpts.signal;
    var tries = 0;
    for (;;) {
      if (signal && signal.aborted) throw stopped(signal);
      var r = await once(method, body, signal);
      var again = tries < retries;
      if (r.status === 429) {
        var ms = Math.max(1, r.retryAfter) * 1000;
        if (!again || ms > MAX_WAIT_MS) throw SlackError('ratelimited', null, { retryAfter: r.retryAfter, tries: tries + 1 });
        await wait(ms, signal);
      } else if (r.failed || r.status >= 500) {
        if (!again) throw SlackError('unreachable', r.failed || ('Slack answered ' + r.status + '. Try again in a minute.'), { tries: tries + 1 });
        await wait(1000 * Math.pow(2, tries), signal);
      } else if (!r.json) {
        throw SlackError('bad_answer', 'Slack answered ' + r.status + ' with no JSON.');
      } else if (!r.json.ok) {
        throw SlackError(r.json.error || 'unknown', null, { slack: r.json });
      } else {
        return r.json;
      }
      tries++;
    }
  }

  return {
    call: call,

    /**
     * A message into a channel. → { channel, ts } (ts = the message's id in Slack)
     * @param message { channel, text, blocks?, attachments? } — fillSlack's message, plus the channel
     */
    post: async function (message, callOpts) {
      var m = message || {};
      if (!m.channel) throw SlackError('channel_not_found', 'Choose the channel to post to.');
      var body = { channel: m.channel, text: m.text || '', unfurl_links: false, unfurl_media: false };
      if (m.blocks) body.blocks = m.blocks;
      if (m.attachments) body.attachments = m.attachments;
      var r = await call('chat.postMessage', body, callOpts);
      return { channel: r.channel, ts: r.ts };
    },

    /** The channels it can post in, A→Z: public ones, and private ones it was invited to. */
    channels: async function (callOpts) {
      var out = [];
      var cursor = '';
      for (var page = 0; page < MAX_CHANNEL_PAGES; page++) {
        var r = await call('conversations.list', { types: 'public_channel,private_channel', exclude_archived: true, limit: 200, cursor: cursor || undefined }, callOpts);
        (r.channels || []).forEach(function (c) { out.push({ id: c.id, name: c.name, isPrivate: Boolean(c.is_private), isMember: Boolean(c.is_member) }); });
        cursor = r.response_metadata && r.response_metadata.next_cursor;
        if (!cursor) break;
      }
      return out.sort(function (a, b) { return a.name < b.name ? -1 : a.name > b.name ? 1 : 0; });
    },

    /** Whether Slack takes the token: { team, botName, botId }. */
    check: async function (callOpts) {
      var r = await call('auth.test', {}, callOpts);
      return { team: r.team, teamId: r.team_id, botName: r.user, botId: r.bot_id || null };
    }
  };
}

// ── AN INCOMING WEBHOOK ─────────────────────────────────────────────────
//
// The other way Slack takes a message: an address Slack made for ONE channel
// (https://hooks.slack.com/services/T…/B…/…). No token, no channel to choose,
// no channel list — and Slack answers "ok" with no message id. The same
// waiting and retrying as the bot.
//
//   var hook = slack.webhook({ url: 'https://hooks.slack.com/services/…' })
//   await hook.post({ text: 'Order 42 delivered', blocks: [...] }, { signal })   → { channel: null, ts: null }

var WEBHOOK_ORIGIN = 'https://hooks.slack.com';

// What a webhook says when it refuses, said as what to do.
var SAY_WEBHOOK = {
  no_service: 'Slack no longer knows this webhook address. It was removed, or the app was uninstalled: make a new one in the Slack app (Incoming Webhooks).',
  no_team: 'The workspace of this webhook is gone.',
  channel_not_found: 'The channel this webhook posts to was deleted. Make a new webhook for another channel.',
  channel_is_archived: 'The channel this webhook posts to is archived.',
  action_prohibited: 'An admin of the workspace stopped this webhook from posting.',
  posting_to_general_channel_denied: 'Only admins may post in that channel.',
  invalid_payload: 'Slack refused the message.',
  invalid_blocks: 'Slack refused the message\'s layout.',
  too_many_attachments: 'The message has too many parts for Slack.'
};

/**
 * @param url        the webhook's address, from the Slack app (Incoming Webhooks)
 * @param origin     where the address may point — https://hooks.slack.com; tests point it at a local server
 * @param timeoutMs  per request
 * @param retries    tries after the first, for 429 / 5xx / a failed connection
 */
function webhook(opts) {
  var o = opts || {};
  var url = String(o.url || '').trim();
  var origin = String(o.origin || WEBHOOK_ORIGIN).replace(/\/+$/, '');
  // Only ever Slack's own address: a saved "webhook" pointing anywhere else
  // would have this server POST to an address someone typed.
  if (url.indexOf(origin + '/services/') !== 0) {
    throw SlackError('no_service', 'A Slack webhook address starts with ' + WEBHOOK_ORIGIN + '/services/ (the Slack app → Incoming Webhooks → Webhook URL).');
  }
  var timeoutMs = o.timeoutMs || DEFAULT_TIMEOUT_MS;
  var retries = o.retries === undefined ? DEFAULT_RETRIES : o.retries;

  async function once(body, signal) {
    var own = new AbortController();
    var t = setTimeout(function () { own.abort(); }, timeoutMs);
    if (t.unref) t.unref();
    var onAbort = function () { own.abort(); };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    try {
      var res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify(body),
        signal: own.signal,
        redirect: 'error'
      });
      var text = '';
      try { text = String(await res.text()).trim(); } catch (e) { /* said below */ }
      return { status: res.status, retryAfter: Number(res.headers.get('retry-after')) || 0, text: text };
    } catch (err) {
      if (signal && signal.aborted) throw stopped(signal);
      if (own.signal.aborted) return { status: 0, failed: 'Slack did not answer within ' + Math.round(timeoutMs / 1000) + ' s' };
      return { status: 0, failed: 'Could not reach Slack: ' + (err.cause && err.cause.code ? err.cause.code : err.message) };
    } finally {
      clearTimeout(t);
      if (signal) signal.removeEventListener('abort', onAbort);
    }
  }

  return {
    /**
     * A message into the webhook's channel. → { channel: null, ts: null } — a
     * webhook says only that Slack took it.
     * @param message { text, blocks?, attachments? } — fillSlack's message; a `channel` in it is ignored
     */
    post: async function (message, callOpts) {
      var m = message || {};
      var signal = callOpts && callOpts.signal;
      var body = { text: m.text || '', unfurl_links: false, unfurl_media: false };
      if (m.blocks) body.blocks = m.blocks;
      if (m.attachments) body.attachments = m.attachments;
      var tries = 0;
      for (;;) {
        if (signal && signal.aborted) throw stopped(signal);
        var r = await once(body, signal);
        var again = tries < retries;
        if (r.status === 429) {
          var ms = Math.max(1, r.retryAfter) * 1000;
          if (!again || ms > MAX_WAIT_MS) throw SlackError('ratelimited', null, { retryAfter: r.retryAfter, tries: tries + 1 });
          await wait(ms, signal);
        } else if (r.failed || r.status >= 500) {
          if (!again) throw SlackError('unreachable', r.failed || ('Slack answered ' + r.status + '. Try again in a minute.'), { tries: tries + 1 });
          await wait(1000 * Math.pow(2, tries), signal);
        } else if (r.status >= 200 && r.status < 300) {
          return { channel: null, ts: null };
        } else {
          var code = /^[a-z_]+$/.test(r.text) ? r.text : 'webhook_' + r.status;
          throw SlackError(code, SAY_WEBHOOK[code] || SAY[code] || ('Slack refused the webhook post (' + r.status + (r.text ? ': ' + r.text.slice(0, 120) : '') + ').'));
        }
        tries++;
      }
    }
  };
}

module.exports = { create: create, webhook: webhook, SlackError: SlackError, SAY: SAY, SAY_WEBHOOK: SAY_WEBHOOK, DEFAULT_ENDPOINT: DEFAULT_ENDPOINT, WEBHOOK_ORIGIN: WEBHOOK_ORIGIN };

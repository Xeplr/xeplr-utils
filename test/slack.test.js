// slack: posting as a bot, its channels, its token — against a real HTTP
// server on this machine that answers as Slack's Web API does (never Slack).

var test = require('node:test');
var assert = require('node:assert');
var http = require('node:http');
var { slack } = require('..');

// A stand-in for slack.com/api: `script` answers each request in turn.
function slackServer(script) {
  var seen = [];
  var server = http.createServer(function (req, res) {
    var body = '';
    req.on('data', function (c) { body += c; });
    req.on('end', function () {
      var call = { method: req.url.slice(1), auth: req.headers.authorization, body: body ? JSON.parse(body) : null };
      seen.push(call);
      var answer = script(call, seen.length) || { ok: true };
      if (answer.hang) return;
      res.writeHead(answer.status || 200, Object.assign({ 'content-type': 'application/json' }, answer.headers || {}));
      res.end(answer.raw !== undefined ? answer.raw : JSON.stringify(answer.json || answer));
    });
  });
  return new Promise(function (resolve) {
    server.listen(0, '127.0.0.1', function () {
      resolve({ endpoint: 'http://127.0.0.1:' + server.address().port, seen: seen, close: function () { server.closeAllConnections(); return new Promise(function (r) { server.close(r); }); } });
    });
  });
}

test('post: the message, with the bot\'s token, no link previews', async function () {
  var s = await slackServer(function () { return { ok: true, channel: 'C1', ts: '1712.0001' }; });
  try {
    var bot = slack.create({ token: 'xoxb-1', endpoint: s.endpoint });
    var r = await bot.post({ channel: 'C1', text: 'Order 42 delivered', blocks: [{ type: 'divider' }] });
    assert.deepEqual(r, { channel: 'C1', ts: '1712.0001' });
    assert.equal(s.seen[0].method, 'chat.postMessage');
    assert.equal(s.seen[0].auth, 'Bearer xoxb-1');
    assert.deepEqual(s.seen[0].body, { channel: 'C1', text: 'Order 42 delivered', unfurl_links: false, unfurl_media: false, blocks: [{ type: 'divider' }] });
    await bot.post({ channel: 'C1', text: 'x', attachments: [{ color: '#22c55e', blocks: [] }] });
    assert.deepEqual(s.seen[1].body.attachments, [{ color: '#22c55e', blocks: [] }]);
    await assert.rejects(bot.post({ text: 'x' }), /Choose the channel/);
  } finally { await s.close(); }
});

test('Slack\'s refusals are said as what to do, with Slack\'s code', async function () {
  var s = await slackServer(function () { return { ok: false, error: 'not_in_channel' }; });
  try {
    var bot = slack.create({ token: 'xoxb-1', endpoint: s.endpoint });
    await assert.rejects(bot.post({ channel: 'C9', text: 'x' }), function (e) { return e.code === 'not_in_channel' && /Invite it there/.test(e.message); });
    assert.equal(s.seen.length, 1, 'a refusal is final: never tried again');
  } finally { await s.close(); }
  var s2 = await slackServer(function () { return { ok: false, error: 'brand_new_error' }; });
  try {
    await assert.rejects(slack.create({ token: 'x', endpoint: s2.endpoint }).check(), /Slack said: brand_new_error/);
  } finally { await s2.close(); }
});

test('"slow down" (429) is waited out for as long as Retry-After says', async function () {
  var s = await slackServer(function (call, n) { return n === 1 ? { status: 429, headers: { 'retry-after': '1' }, json: { ok: false, error: 'ratelimited' } } : { ok: true, channel: 'C1', ts: '2' }; });
  try {
    var t0 = Date.now();
    var r = await slack.create({ token: 'x', endpoint: s.endpoint }).post({ channel: 'C1', text: 'x' });
    assert.equal(r.ts, '2');
    assert.ok(Date.now() - t0 >= 950, 'waited the second Slack asked for');
    assert.equal(s.seen.length, 2);
  } finally { await s.close(); }
});

test('...but a wait longer than 30 s, or too many, gives up', async function () {
  var s = await slackServer(function () { return { status: 429, headers: { 'retry-after': '120' }, json: { ok: false, error: 'ratelimited' } }; });
  try {
    await assert.rejects(slack.create({ token: 'x', endpoint: s.endpoint }).post({ channel: 'C1', text: 'x' }), function (e) { return e.code === 'ratelimited' && e.retryAfter === 120; });
    assert.equal(s.seen.length, 1);
  } finally { await s.close(); }
});

test('a 5xx is tried again after a second; then it says Slack could not be reached', async function () {
  var s = await slackServer(function () { return { status: 503, raw: 'down' }; });
  try {
    await assert.rejects(slack.create({ token: 'x', endpoint: s.endpoint, retries: 1 }).post({ channel: 'C1', text: 'x' }), function (e) { return e.code === 'unreachable' && /503/.test(e.message) && e.tries === 2; });
    assert.equal(s.seen.length, 2);
  } finally { await s.close(); }
});

test('nothing listening: said, not thrown raw', async function () {
  var s = await slackServer(function () { return {}; });
  var endpoint = s.endpoint;
  await s.close();
  await assert.rejects(slack.create({ token: 'x', endpoint: endpoint, retries: 0 }).check(), function (e) { return e.code === 'unreachable' && /Could not reach Slack/.test(e.message); });
});

test('the signal stops the request, and a wait', async function () {
  var s = await slackServer(function () { return { hang: true }; });
  try {
    var stop = new AbortController();
    var p = slack.create({ token: 'x', endpoint: s.endpoint }).post({ channel: 'C1', text: 'x' }, { signal: stop.signal });
    setTimeout(function () { stop.abort(); }, 100);
    await assert.rejects(p, function (e) { return e.name === 'AbortError'; });
  } finally { await s.close(); }
  var s2 = await slackServer(function () { return { status: 429, headers: { 'retry-after': '20' }, json: { ok: false } }; });
  try {
    var stop2 = new AbortController();
    var t0 = Date.now();
    var p2 = slack.create({ token: 'x', endpoint: s2.endpoint }).post({ channel: 'C1', text: 'x' }, { signal: stop2.signal });
    setTimeout(function () { stop2.abort(); }, 200);
    await assert.rejects(p2, function (e) { return e.name === 'AbortError'; });
    assert.ok(Date.now() - t0 < 2000, 'the 20 s wait ended with the signal');
  } finally { await s2.close(); }
});

test('a request Slack never answers ends at the time limit', async function () {
  var s = await slackServer(function () { return { hang: true }; });
  try {
    await assert.rejects(slack.create({ token: 'x', endpoint: s.endpoint, timeoutMs: 200, retries: 0 }).check(), /did not answer within/);
  } finally { await s.close(); }
});

test('channels: every page, A→Z, public and private', async function () {
  var s = await slackServer(function (call, n) {
    if (n === 1) return { ok: true, channels: [{ id: 'C2', name: 'shipping', is_private: false, is_member: true }], response_metadata: { next_cursor: 'p2' } };
    return { ok: true, channels: [{ id: 'G1', name: 'ops', is_private: true, is_member: true }], response_metadata: { next_cursor: '' } };
  });
  try {
    var list = await slack.create({ token: 'x', endpoint: s.endpoint }).channels();
    assert.deepEqual(list, [{ id: 'G1', name: 'ops', isPrivate: true, isMember: true }, { id: 'C2', name: 'shipping', isPrivate: false, isMember: true }]);
    assert.equal(s.seen[0].body.types, 'public_channel,private_channel');
    assert.equal(s.seen[1].body.cursor, 'p2');
  } finally { await s.close(); }
});

test('check: the workspace and the bot', async function () {
  var s = await slackServer(function () { return { ok: true, team: 'Acme', team_id: 'T1', user: 'notifier', bot_id: 'B1' }; });
  try {
    assert.deepEqual(await slack.create({ token: 'x', endpoint: s.endpoint }).check(), { team: 'Acme', teamId: 'T1', botName: 'notifier', botId: 'B1' });
    assert.equal(s.seen[0].method, 'auth.test');
  } finally { await s.close(); }
});

test('no token: refused at once', function () {
  assert.throws(function () { slack.create({}); }, /pass \{ token \}/);
});

// ── An incoming webhook ──────────────────────────────────────────────────

// A stand-in for hooks.slack.com: answers in plain text, as Slack does.
function hookServer(script) {
  var seen = [];
  var server = http.createServer(function (req, res) {
    var body = '';
    req.on('data', function (c) { body += c; });
    req.on('end', function () {
      seen.push({ path: req.url, auth: req.headers.authorization, body: body ? JSON.parse(body) : null });
      var a = script(seen.length) || { status: 200, text: 'ok' };
      res.writeHead(a.status, Object.assign({ 'content-type': 'text/plain' }, a.headers || {}));
      res.end(a.text || '');
    });
  });
  return new Promise(function (resolve) {
    server.listen(0, '127.0.0.1', function () {
      var origin = 'http://127.0.0.1:' + server.address().port;
      resolve({ origin: origin, url: origin + '/services/T1/B1/abc', seen: seen, close: function () { server.closeAllConnections(); return new Promise(function (r) { server.close(r); }); } });
    });
  });
}

test('webhook: posts the message to the address, no token, no channel', async function () {
  var s = await hookServer(function () { return { status: 200, text: 'ok' }; });
  try {
    var r = await slack.webhook({ url: s.url, origin: s.origin }).post({ channel: 'C9', text: 'Order 42 delivered', blocks: [{ type: 'divider' }] });
    assert.deepEqual(r, { channel: null, ts: null });
    assert.equal(s.seen[0].path, '/services/T1/B1/abc');
    assert.equal(s.seen[0].auth, undefined);
    assert.deepEqual(s.seen[0].body, { text: 'Order 42 delivered', unfurl_links: false, unfurl_media: false, blocks: [{ type: 'divider' }] });
  } finally { await s.close(); }
});

test('webhook: only Slack\'s own address is taken', function () {
  assert.throws(function () { slack.webhook({ url: 'https://evil.example.com/services/T1/B1/x' }); }, /hooks\.slack\.com\/services/);
  assert.throws(function () { slack.webhook({ url: 'https://hooks.slack.com.evil.example/services/x' }); }, /hooks\.slack\.com\/services/);
  assert.doesNotThrow(function () { slack.webhook({ url: 'https://hooks.slack.com/services/T1/B1/x' }); });
});

test('webhook: a refusal says what to do; a 429 is waited out; a 5xx tried again', async function () {
  var s = await hookServer(function () { return { status: 404, text: 'no_service' }; });
  try {
    await assert.rejects(slack.webhook({ url: s.url, origin: s.origin }).post({ text: 'x' }), function (e) {
      return e.name === 'SlackError' && e.code === 'no_service' && /Incoming Webhooks/.test(e.message);
    });
    assert.equal(s.seen.length, 1);
  } finally { await s.close(); }

  var n = 0;
  s = await hookServer(function (i) { n = i; return i === 1 ? { status: 429, text: 'rate_limited', headers: { 'retry-after': '1' } } : i === 2 ? { status: 503, text: '' } : { status: 200, text: 'ok' }; });
  try {
    var r = await slack.webhook({ url: s.url, origin: s.origin }).post({ text: 'x' });
    assert.deepEqual(r, { channel: null, ts: null });
    assert.equal(n, 3);
  } finally { await s.close(); }
});

test('webhook: stopping it stops the wait', async function () {
  var s = await hookServer(function () { return { status: 429, text: 'rate_limited', headers: { 'retry-after': '20' } }; });
  try {
    var ctl = new AbortController();
    setTimeout(function () { ctl.abort(new Error('Nobody is waiting')); }, 200).unref();
    var t0 = Date.now();
    await assert.rejects(slack.webhook({ url: s.url, origin: s.origin }).post({ text: 'x' }, { signal: ctl.signal }), /Nobody is waiting/);
    assert.ok(Date.now() - t0 < 5000);
  } finally { await s.close(); }
});

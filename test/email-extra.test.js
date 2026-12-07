// sendEmail's sixth argument — a plain-text part and mail headers — over a real
// SMTP conversation: what the server receives is the message, read whole.
var test = require('node:test');
var assert = require('node:assert/strict');
var net = require('node:net');

// An SMTP server that keeps each message it is given (DATA … ".").
function smtpServer() {
  var messages = [];
  return new Promise(function(resolve) {
    var server = net.createServer(function(socket) {
      var inData = false;
      var buf = '';
      socket.write('220 test ESMTP\r\n');
      socket.on('data', function(chunk) {
        buf += String(chunk);
        var i;
        while ((i = buf.indexOf('\r\n')) !== -1) {
          var line = buf.slice(0, i);
          buf = buf.slice(i + 2);
          if (inData) {
            if (line === '.') { inData = false; socket.write('250 queued\r\n'); }
            else messages[messages.length - 1] += line + '\n';
            continue;
          }
          if (/^(EHLO|HELO)/i.test(line)) socket.write('250-test\r\n250 OK\r\n');
          else if (/^DATA/i.test(line)) { inData = true; messages.push(''); socket.write('354 go on\r\n'); }
          else if (/^QUIT/i.test(line)) { socket.write('221 bye\r\n'); socket.end(); }
          else socket.write('250 OK\r\n');
        }
      });
    });
    server.listen(0, '127.0.0.1', function() { resolve({ server: server, messages: messages }); });
  });
}

function fresh() {
  delete require.cache[require.resolve('../lib/email')];
  return require('../lib/email');
}

test('a text part and List-Unsubscribe headers reach the message', async function() {
  var s = await smtpServer();
  try {
    var email = fresh();
    email.configureEmail({ provider: 'smtp', smtp: { host: '127.0.0.1', port: s.server.address().port, secure: false, ignoreTLS: true, from: 'shop@example.com' } });
    await email.sendEmail(['ann@example.com'], 'Hello', '<p>Hello <b>Ann</b></p>', null, null, {
      text: 'Hello Ann',
      headers: { 'List-Unsubscribe': '<https://app.example/email/u/abc>', 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click', 'X-Xeplr-Send': 'abc' }
    });
    var msg = s.messages[0];
    assert.match(msg, /^List-Unsubscribe: <https:\/\/app\.example\/email\/u\/abc>$/m);
    assert.match(msg, /^List-Unsubscribe-Post: List-Unsubscribe=One-Click$/m);
    assert.match(msg, /^X-Xeplr-Send: abc$/m);
    assert.match(msg, /Content-Type: text\/plain[\s\S]*Hello Ann/);
    assert.match(msg, /Content-Type: text\/html/);
  } finally { s.server.close(); }
});

test('without the sixth argument the message is as before: html only, no extra headers', async function() {
  var s = await smtpServer();
  try {
    var email = fresh();
    email.configureEmail({ provider: 'smtp', smtp: { host: '127.0.0.1', port: s.server.address().port, secure: false, ignoreTLS: true, from: 'shop@example.com' } });
    await email.sendEmail(['ann@example.com'], 'Hello', '<p>Hello</p>');
    assert.doesNotMatch(s.messages[0], /List-Unsubscribe|text\/plain/);
  } finally { s.server.close(); }
});

test('a header that decides where the mail goes is refused, and so is a line break', async function() {
  var email = fresh();
  email.configureEmail({ provider: 'smtp', smtp: { host: '127.0.0.1', port: 1, from: 'shop@example.com' } });
  await assert.rejects(email.sendEmail(['a@example.com'], 's', 'h', null, null, { headers: { Bcc: 'x@evil.example' } }), /cannot be set here/);
  await assert.rejects(email.sendEmail(['a@example.com'], 's', 'h', null, null, { headers: { 'X-Note': 'a\r\nBcc: x@evil.example' } }), /line break/);
});

function waitFor(cond, ms) {
  var until = Date.now() + (ms || 5000);
  return new Promise(function(resolve, reject) {
    (function tick() {
      Promise.resolve(cond()).then(function(ok) {
        if (ok) return resolve();
        if (Date.now() > until) return reject(new Error('timed out'));
        setTimeout(tick, 20).unref();
      });
    })();
  });
}

test('queued: the text part and headers survive the queue, and a retry, to the dead letter', async function() {
  var s = await smtpServer();
  var email = fresh();
  var origError = console.error;
  console.error = function() {};
  try {
    // Sent through the queue to a real server: the headers are still there.
    email.configureEmail({ provider: 'smtp', useQueue: true, retryIntervalInSeconds: 0.05, maxRetries: 2,
      smtp: { host: '127.0.0.1', port: s.server.address().port, secure: false, ignoreTLS: true, from: 'shop@example.com' } });
    await email.sendEmail(['ann@example.com'], 'Hello', '<p>Hi</p>', null, null, { text: 'Hi', headers: { 'X-Xeplr-Send': 'q1' } });
    await waitFor(function() { return s.messages.length === 1; });
    assert.match(s.messages[0], /^X-Xeplr-Send: q1$/m);

    // A server that is not there: retried, then kept in the dead letter WITH its extra.
    email = fresh();
    email.configureEmail({ provider: 'smtp', useQueue: true, retryIntervalInSeconds: 0.05, maxRetries: 2,
      smtp: { host: '127.0.0.1', port: 1, secure: false, ignoreTLS: true, from: 'shop@example.com', connectionTimeout: 200 } });
    await email.sendEmail(['ann@example.com'], 'Hello', '<p>Hi</p>', null, null, { text: 'Hi', headers: { 'X-Xeplr-Send': 'q2' } });
    await waitFor(async function() { return (await email.getDeadLetterQueue().list()).length === 1; });
    var dead = (await email.getDeadLetterQueue().list())[0];
    assert.equal(dead.extra.headers['X-Xeplr-Send'], 'q2');
    assert.equal(dead.extra.text, 'Hi');
    // Replayed: back on the queue with its extra.
    assert.equal(await email.replayDeadLetters(), 1);
  } finally {
    console.error = origError;
    s.server.close();
  }
});

// Brevo is an outside service: its request is read where it leaves the process.
test('brevo: the text part and headers go in the request', async function() {
  var email = fresh();
  var sent = null;
  var realFetch = global.fetch;
  global.fetch = async function(url, init) { sent = { url: url, body: JSON.parse(init.body) }; return { ok: true, json: async function() { return {}; } }; };
  try {
    email.configureEmail({ provider: 'brevo', brevo: { apiKey: 'k', fromEmail: 'shop@example.com', fromName: 'Shop' } });
    await email.sendEmail(['ann@example.com'], 'Hello', '<p>Hi</p>', null, null, { text: 'Hi', headers: { 'List-Unsubscribe': '<https://app.example/u>' } });
    assert.equal(sent.body.textContent, 'Hi');
    assert.equal(sent.body.headers['List-Unsubscribe'], '<https://app.example/u>');
  } finally { global.fetch = realFetch; }
});

// SES through the real AWS SDK, at a local endpoint (AWS_ENDPOINT_URL): the
// request it signs and sends is the one read here.
function httpCatcher() {
  var http = require('node:http');
  var got = [];
  return new Promise(function(resolve) {
    var server = http.createServer(function(req, res) {
      var body = '';
      req.on('data', function(c) { body += c; });
      req.on('end', function() {
        got.push({ url: req.url, body: body });
        if (/\/v2\//.test(req.url)) { res.setHeader('content-type', 'application/json'); res.end('{"MessageId":"m1"}'); }
        else { res.setHeader('content-type', 'text/xml'); res.end('<SendEmailResponse xmlns="http://ses.amazonaws.com/doc/2010-12-01/"><SendEmailResult><MessageId>m1</MessageId></SendEmailResult></SendEmailResponse>'); }
      });
    });
    server.listen(0, '127.0.0.1', function() { resolve({ server: server, got: got }); });
  });
}

test('aws: the text part in the simple request, headers sent raw', async function() {
  var c = await httpCatcher();
  var before = process.env.AWS_ENDPOINT_URL;
  process.env.AWS_ENDPOINT_URL = 'http://127.0.0.1:' + c.server.address().port;
  try {
    var email = fresh();
    email.configureEmail({ provider: 'aws', aws: { region: 'eu-west-1', accessKeyId: 'AKIDTEST', secretAccessKey: 'secret', from: 'shop@example.com' } });
    await email.sendEmail(['ann@example.com'], 'Hello', '<p>Hi</p>', null, null, { text: 'Hi there' });
    assert.match(decodeURIComponent(c.got[0].body.replace(/\+/g, ' ')), /Message\.Body\.Text\.Data=Hi there/);

    await email.sendEmail(['ann@example.com'], 'Hello', '<p>Hi</p>', null, null, { headers: { 'List-Unsubscribe': '<https://app.example/u>' } });
    var raw = Buffer.from(JSON.parse(c.got[1].body).Content.Raw.Data, 'base64').toString();
    assert.match(raw, /^List-Unsubscribe: <https:\/\/app\.example\/u>$/m);
  } finally {
    if (before === undefined) delete process.env.AWS_ENDPOINT_URL; else process.env.AWS_ENDPOINT_URL = before;
    c.server.close();
  }
});

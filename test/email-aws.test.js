// EMAIL THROUGH AMAZON SES, the whole way: configureFromEnv() → sendEmail() →
// the real @aws-sdk clients, pointed at a local stand-in (AWS_ENDPOINT_URL),
// so what reaches "Amazon" is what a real send would post. A configured aws
// email once had no settings at all and crashed on "undefined.region"
// (bi.xeplr.com, 2026-12-31) — this is the test that was missing.
var test = require('node:test');
var assert = require('node:assert');
var http = require('node:http');

var seen = [];
var server;
var ENV = ['EMAIL_PROVIDER', 'AWS_REGION', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SES_FROM', 'AWS_ENDPOINT_URL'];

function fresh(env) {
  ENV.forEach(function(k) { delete process.env[k]; });
  Object.assign(process.env, env);
  delete require.cache[require.resolve('../lib/email')];
  return require('../lib/email');
}

test.before(async function() {
  server = http.createServer(function(req, res) {
    var body = '';
    req.on('data', function(c) { body += c; });
    req.on('end', function() {
      seen.push({ method: req.method, url: req.url, auth: req.headers.authorization || '', body: body });
      if (req.url.indexOf('/v2/email/outbound-emails') === 0) {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ MessageId: 'v2-1' }));
      }
      res.writeHead(200, { 'content-type': 'text/xml' });
      res.end('<SendEmailResponse xmlns="http://ses.amazonaws.com/doc/2010-12-01/"><SendEmailResult><MessageId>v1-1</MessageId></SendEmailResult><ResponseMetadata><RequestId>r</RequestId></ResponseMetadata></SendEmailResponse>');
    });
  });
  await new Promise(function(r) { server.listen(0, '127.0.0.1', r); });
});
test.after(function() { server.close(); ENV.forEach(function(k) { delete process.env[k]; }); });

var AWS = function() {
  return { EMAIL_PROVIDER: 'aws', AWS_REGION: 'eu-west-1', AWS_ACCESS_KEY_ID: 'AKIATEST', AWS_SECRET_ACCESS_KEY: 'secret', AWS_SES_FROM: 'noreply@example.com',
    AWS_ENDPOINT_URL: 'http://127.0.0.1:' + server.address().port };
};

test('a plain email goes to SES as SendEmail, from the address set, signed with the key set', async function() {
  var email = fresh(AWS());
  assert.equal(email.configureFromEnv(), true);
  seen = [];
  await email.sendEmail('kshitij@example.com', 'You are invited', '<p>Join us</p>');
  assert.equal(seen.length, 1, 'one call to SES');
  var form = new URLSearchParams(seen[0].body);
  assert.equal(form.get('Action'), 'SendEmail');
  assert.equal(form.get('Source'), 'noreply@example.com');
  assert.equal(form.get('Destination.ToAddresses.member.1'), 'kshitij@example.com');
  assert.equal(form.get('Message.Subject.Data'), 'You are invited');
  assert.match(seen[0].auth, /Credential=AKIATEST\/\d+\/eu-west-1\/ses\//, 'signed for the region and key set');
});

test('an email with headers goes raw through SES v2', async function() {
  var email = fresh(AWS());
  email.configureFromEnv();
  seen = [];
  await email.sendEmail('kshitij@example.com', 'Tracked', '<p>Hi</p>', null, null, { headers: { 'X-Entity-Ref-ID': 'abc' } });
  assert.equal(seen.length, 1);
  assert.match(seen[0].url, /^\/v2\/email\/outbound-emails/);
  var raw = Buffer.from(JSON.parse(seen[0].body).Content.Raw.Data, 'base64').toString();
  assert.match(raw, /X-Entity-Ref-ID: abc/);
  assert.match(raw, /From: noreply@example.com/);
});

test('aws with a setting missing says which one, not "undefined.region"', async function() {
  var env = AWS();
  delete env.AWS_REGION;
  var email = fresh(env);
  email.configureFromEnv();
  await assert.rejects(email.sendEmail('a@b.c', 's', '<p>x</p>'), function(err) {
    assert.match(err.message, /Email is set to aws but AWS_REGION is not set/);
    assert.equal(err.code, 'EMAIL_NOT_SET_UP');
    return true;
  });
});

test('emailConfigFromEnv builds the aws settings, as it does smtp\'s', function() {
  var email = fresh(AWS());
  assert.deepEqual(email.emailConfigFromEnv().aws, { region: 'eu-west-1', accessKeyId: 'AKIATEST', secretAccessKey: 'secret', from: 'noreply@example.com' });
});

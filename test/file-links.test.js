// FileLinks: a file handed out by a link that expires, served whole or in
// parts over real HTTP, and a download that resumes after a break. The same
// rules in one process ('memory') and across processes ('redis' — two
// FileLinks of one prefix stand for two API workers). Redis tests skip,
// saying so, when no Redis answers.
var test = require('node:test');
var assert = require('node:assert/strict');
var fs = require('fs');
var os = require('os');
var path = require('path');
var http = require('http');
var crypto = require('crypto');
var cluster = require('cluster');
var FileLinks = require('../lib/fileLinks');

var dir = fs.mkdtempSync(path.join(os.tmpdir(), 'file-links-'));
test.after(async function() {
  fs.rmSync(dir, { recursive: true, force: true });
  try { await require('../lib/cache').getClient().quit(); } catch (e) { /* none */ }
});

function file(name, bytes) {
  var p = path.join(dir, name);
  fs.writeFileSync(p, bytes);
  return p;
}

async function redisUp() {
  process.env.REDIS_PREFIX = process.env.REDIS_PREFIX || ('xeplr-utils-test-' + process.pid + ':');
  try { await require('../lib/cache').getClient().ping(); return true; } catch (e) { return false; }
}

/** A real server: /f/:token served by `links`, plus whatever `extra` answers. */
function serve(links, extra) {
  var handler = links ? links.handler() : null;
  var server = http.createServer(function(req, res) {
    if (extra && extra(req, res) !== false) return;
    if (handler && req.url.indexOf('/f/') === 0) return handler(req, res);
    res.writeHead(404); res.end();
  });
  return new Promise(function(resolve) {
    server.listen(0, '127.0.0.1', function() {
      resolve({ base: 'http://127.0.0.1:' + server.address().port, close: function() { server.closeAllConnections(); return new Promise(function(r) { server.close(r); }); } });
    });
  });
}

['memory', 'redis'].forEach(function(store) {
  test(store + ': a link serves its file, whole and in parts; closing its group ends it', async function(t) {
    if (store === 'redis' && !(await redisUp())) { t.skip('no Redis available'); return; }
    var prefix = 'fl-test-' + process.pid + '-' + Date.now();
    var maker = new FileLinks({ store: store, prefix: prefix });
    // Redis: served by another FileLinks of the same prefix — another worker.
    var server = store === 'redis' ? new FileLinks({ store: store, prefix: prefix }) : maker;
    var body = crypto.randomBytes(5000);
    var f = file(store + '-a.bin', body);
    var token = await maker.create(f, { seconds: 60, group: 'run-1', name: 'job file.bin' });
    assert.match(token, /^[0-9a-f]{64}$/);
    var s = await serve(server);
    try {
      var whole = await fetch(s.base + '/f/' + token);
      assert.equal(whole.status, 200);
      assert.equal(whole.headers.get('accept-ranges'), 'bytes');
      assert.match(whole.headers.get('content-disposition'), /job_file\.bin/);
      assert.deepEqual(Buffer.from(await whole.arrayBuffer()), body);

      var part = await fetch(s.base + '/f/' + token, { headers: { Range: 'bytes=100-199' } });
      assert.equal(part.status, 206);
      assert.equal(part.headers.get('content-range'), 'bytes 100-199/5000');
      assert.deepEqual(Buffer.from(await part.arrayBuffer()), body.subarray(100, 200));

      var tail = await fetch(s.base + '/f/' + token, { headers: { Range: 'bytes=-10' } });
      assert.deepEqual(Buffer.from(await tail.arrayBuffer()), body.subarray(4990));

      var past = await fetch(s.base + '/f/' + token, { headers: { Range: 'bytes=6000-' } });
      assert.equal(past.status, 416);
      assert.equal(past.headers.get('content-range'), 'bytes */5000');

      var head = await fetch(s.base + '/f/' + token, { method: 'HEAD' });
      assert.equal(head.headers.get('content-length'), '5000');

      assert.equal(await maker.closeGroup('run-1'), 1);
      var closed = await fetch(s.base + '/f/' + token);
      assert.equal(closed.status, 410);
      assert.equal(await closed.text(), 'This link has expired.');
    } finally { await s.close(); }
  });

  test(store + ': a link ends at its time', async function(t) {
    if (store === 'redis' && !(await redisUp())) { t.skip('no Redis available'); return; }
    var links = new FileLinks({ store: store, prefix: 'fl-time-' + process.pid + '-' + Date.now() });
    var token = await links.create(file(store + '-b.bin', 'x'), { seconds: 1 });
    assert.ok(await links.find(token));
    await new Promise(function(r) { setTimeout(r, 1100); });
    assert.equal(await links.find(token), null);
  });
});

test('refuses what is not an absolute, existing file, and a time out of range', async function() {
  var links = new FileLinks();
  await assert.rejects(links.create('rel/x.bin', { seconds: 5 }), /absolute path/);
  await assert.rejects(links.create(path.join(dir, 'missing'), { seconds: 5 }), /There is no file/);
  await assert.rejects(links.create(dir, { seconds: 5 }), /is not a file/);
  var f = file('c.bin', 'x');
  await assert.rejects(links.create(f, {}), /between 1 second and 7 days/);
  await assert.rejects(links.create(f, { seconds: FileLinks.MAX_SECONDS + 1 }), /7 days/);
  assert.equal(await links.find('not-a-token'), null);
  assert.equal(await links.closeGroup(''), 0);
  assert.equal(await links.closeGroup('never-made'), 0);
});

test('a link to a file that has gone answers 404; an unknown token 410', async function() {
  var links = new FileLinks();
  var f = file('gone.bin', 'x');
  var token = await links.create(f, { seconds: 60 });
  fs.rmSync(f);
  var s = await serve(links);
  try {
    assert.equal((await fetch(s.base + '/f/' + token)).status, 404);
    assert.equal((await fetch(s.base + '/f/' + 'a'.repeat(64))).status, 410);
  } finally { await s.close(); }
});

test('an empty file is served', async function() {
  var links = new FileLinks();
  var token = await links.create(file('empty.bin', ''), { seconds: 60 });
  var s = await serve(links);
  try {
    var r = await fetch(s.base + '/f/' + token);
    assert.equal(r.status, 200);
    assert.equal((await r.arrayBuffer()).byteLength, 0);
  } finally { await s.close(); }
});

test('download resumes after the connection breaks, and ends whole', async function() {
  var links = new FileLinks();
  var body = crypto.randomBytes(300000);
  var token = await links.create(file('big.bin', body), { seconds: 60 });
  var cut = 0;
  var ranges = [];
  var s = await serve(links, function(req, res) {
    if (req.url.indexOf('/cut/') !== 0) return false;
    ranges.push(req.headers.range || null);
    if (cut++ < 2) {
      // Send part of the file, then drop the connection.
      var from = req.headers.range ? Number(/bytes=(\d+)-/.exec(req.headers.range)[1]) : 0;
      res.writeHead(from ? 206 : 200, { 'Content-Length': body.length - from, 'Content-Range': 'bytes ' + from + '-' + (body.length - 1) + '/' + body.length });
      res.write(body.subarray(from, from + 50000));
      setTimeout(function() { res.destroy(); }, 20);
      return;
    }
    req.url = '/f/' + token;
    links.handler()(req, res);
  });
  try {
    var dest = path.join(dir, 'out', 'big.bin');
    var seen = 0;
    var got = await FileLinks.download(s.base + '/cut/' + token, dest, { onBytes: function(d) { seen = d; } });
    assert.equal(got.bytes, body.length);
    assert.equal(got.resumed, 2, 'carried on twice after a break');
    assert.deepEqual(fs.readFileSync(dest), body);
    assert.equal(seen, body.length);
    assert.equal(ranges[0], null);
    assert.equal(ranges[1], 'bytes=50000-', 'asked only for the rest');
    assert.equal(ranges[2], 'bytes=100000-');
  } finally { await s.close(); }
});

test('download: a server that ignores Range sends it all again, and it starts over', async function() {
  var body = Buffer.from('0123456789');
  var s = await serve(null, function(req, res) { res.writeHead(200, { 'Content-Length': body.length }); res.end(body); });
  try {
    var dest = path.join(dir, 'norange.bin');
    fs.writeFileSync(dest, '01234');
    var got = await FileLinks.download(s.base + '/x', dest);
    assert.equal(got.bytes, 10);
    assert.equal(fs.readFileSync(dest, 'utf8'), '0123456789');
  } finally { await s.close(); }
});

test('download: already whole (416 with the same size) is done; fresh starts from nothing', async function() {
  var links = new FileLinks();
  var body = Buffer.from('abcdef');
  var token = await links.create(file('whole.bin', body), { seconds: 60 });
  var s = await serve(links);
  try {
    var dest = path.join(dir, 'whole-out.bin');
    fs.writeFileSync(dest, body);
    assert.equal((await FileLinks.download(s.base + '/f/' + token, dest)).bytes, 6);
    fs.writeFileSync(dest, 'zz');
    assert.equal((await FileLinks.download(s.base + '/f/' + token, dest, { fresh: true })).bytes, 6);
    assert.equal(fs.readFileSync(dest, 'utf8'), 'abcdef');
    // Longer than the file there: thrown away and fetched again.
    fs.writeFileSync(dest, 'abcdefghij');
    assert.equal((await FileLinks.download(s.base + '/f/' + token, dest)).bytes, 6);
    assert.equal(fs.readFileSync(dest, 'utf8'), 'abcdef');
  } finally { await s.close(); }
});

test('download: an expired link and a refusal end it at once; 5xx and network failures are tried again', async function() {
  var hits = 0;
  var s = await serve(null, function(req, res) {
    if (req.url === '/gone') { res.writeHead(410); res.end('This link has expired.'); return; }
    if (req.url === '/no') { res.writeHead(403); res.end('wrong key'); return; }
    if (req.url === '/flaky') { hits++; if (hits < 2) { res.writeHead(503); res.end(); return; } res.writeHead(200, { 'Content-Length': 2 }); res.end('ok'); return; }
    if (req.url === '/down') { res.writeHead(500); res.end(); return; }
    if (req.url === '/odd') { res.writeHead(204); res.end(); return; }
    if (req.url === '/long') { res.writeHead(206, { 'Content-Range': 'bytes 0-1/2' }); res.end('abcd'); return; }
    if (req.url === '/short') { res.writeHead(206, { 'Content-Range': 'bytes 0-9/10' }); res.end('abc'); return; }
    return false;
  });
  try {
    await assert.rejects(FileLinks.download(s.base + '/gone', path.join(dir, 'g.bin')), function(e) { return e.code === 'LINK_EXPIRED' && /has expired/.test(e.message); });
    await assert.rejects(FileLinks.download(s.base + '/no', path.join(dir, 'n.bin')), function(e) { return e.code === 'DOWNLOAD_REFUSED' && /403 wrong key/.test(e.message); });
    assert.equal((await FileLinks.download(s.base + '/flaky', path.join(dir, 'f.bin'))).bytes, 2);
    await assert.rejects(FileLinks.download(s.base + '/down', path.join(dir, 'd.bin'), { retries: 0 }), /answered 500/);
    await assert.rejects(FileLinks.download(s.base + '/odd', path.join(dir, 'o.bin'), { retries: 0 }), /answered 204/);
    await assert.rejects(FileLinks.download(s.base + '/long', path.join(dir, 'l.bin'), { retries: 0 }), /longer than the server said/);
    await assert.rejects(FileLinks.download(s.base + '/short', path.join(dir, 's.bin'), { retries: 0 }), /came through short/);
    await assert.rejects(FileLinks.download('http://127.0.0.1:1/x', path.join(dir, 'x.bin'), { retries: 0 }), function(e) { return e.code === 'DOWNLOAD_FAILED'; });
    await assert.rejects(FileLinks.download(s.base + '/x', 'rel.bin'), /absolute destination/);
  } finally { await s.close(); }
});

test('download: stopped by its signal', async function() {
  var s = await serve(null, function(req, res) { res.writeHead(200, { 'Content-Length': 1000000 }); res.write(Buffer.alloc(1000)); });
  try {
    var ac = new AbortController();
    var p = FileLinks.download(s.base + '/slow', path.join(dir, 'slow.bin'), { signal: ac.signal, retries: 0 });
    setTimeout(function() { ac.abort(); }, 100);
    await assert.rejects(p, function(e) { return e.code === 'STOPPED'; });
    var p2 = FileLinks.download(s.base + '/slow', path.join(dir, 'slow2.bin'), { signal: AbortSignal.abort() });
    await assert.rejects(p2, function(e) { return e.code === 'STOPPED'; });
  } finally { await s.close(); }
});

test('fromEnv follows XEPLR_RUNS_STORE', function() {
  var was = process.env.XEPLR_RUNS_STORE;
  try {
    delete process.env.XEPLR_RUNS_STORE;
    assert.equal(FileLinks.fromEnv().mode, 'memory');
    process.env.XEPLR_RUNS_STORE = 'redis';
    assert.equal(FileLinks.fromEnv().mode, 'redis');
    process.env.XEPLR_RUNS_STORE = 'disk';
    assert.throws(function() { FileLinks.fromEnv(); }, /must be redis or memory/);
    delete process.env.XEPLR_RUNS_STORE;
    var isWorker = Object.getOwnPropertyDescriptor(cluster, 'isWorker');
    Object.defineProperty(cluster, 'isWorker', { value: true, configurable: true });
    try { assert.throws(function() { FileLinks.fromEnv(); }, /cluster worker/); }
    finally { Object.defineProperty(cluster, 'isWorker', isWorker); }
  } finally { if (was === undefined) delete process.env.XEPLR_RUNS_STORE; else process.env.XEPLR_RUNS_STORE = was; }
});

test('redis store without a client says so', async function() {
  var links = new FileLinks({ store: 'redis', client: function() { return null; } });
  await assert.rejects(links.create(file('r.bin', 'x'), { seconds: 5 }), /no Redis client/);
});

test('rangeOf reads the forms of Range', function() {
  assert.equal(FileLinks.rangeOf('', 10), undefined);
  assert.deepEqual(FileLinks.rangeOf('bytes=2-4', 10), { start: 2, end: 4 });
  assert.deepEqual(FileLinks.rangeOf('bytes=2-99', 10), { start: 2, end: 9 });
  assert.equal(FileLinks.rangeOf('bytes=-', 10), null);
  assert.equal(FileLinks.rangeOf('bytes=5-2', 10), null);
  assert.equal(FileLinks.rangeOf('items=1-2', 10), null);
});

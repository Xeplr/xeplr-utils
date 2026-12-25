// FILE LINKS — a file on this server handed to another machine by a link that
// expires, and a download that picks up where it broke off.
//
// For work that crosses machines without a shared folder: an app prepares
// files for a job, gives each one a link, and the other machine downloads
// them (AutoML's model server pulling a training's rows; later an export or a
// backup handed out the same way). The link is the only credential: a long
// random token, valid until its time or until its group is closed, whichever
// comes first.
//
//   var FileLinks = require('@xeplr/utils/lib/fileLinks')
//   var links = FileLinks.fromEnv()                       // same store as runs (XEPLR_RUNS_STORE)
//   var token = await links.create('/abs/path/job.json', { group: runId, seconds: 3600 })
//   app.get('/public/files/:token', links.handler())      // the app mounts it once, public
//   await links.closeGroup(runId)                         // the run ended: every link of it dies
//
//   await FileLinks.download(url, '/abs/dest', { headers, signal })   // on the other machine
//
// A LINK LASTS AS LONG AS ITS WORK, not one use: a download that breaks is
// resumed by asking for the same link again from the byte it reached
// (`Range`), so a one-use link would make resuming impossible. Each link
// still covers one file, and closing its group (the run ending, however it
// ends) ends all of them.
//
// store: 'redis'   any process of the app can serve a link another one made
//                  (@xeplr/utils' cache client, or `client`).
// store: 'memory'  this process only — one process, a test.
//
// Serving checks the file again at every request: a link to a file that has
// gone answers 404, an expired or closed one 410. Paths are absolute, never
// taken from the request.

var fs = require('fs');
var path = require('path');
var crypto = require('crypto');
var cluster = require('cluster');
var { pipeline } = require('stream/promises');
var { Readable } = require('stream');
var { setTimeout: wait } = require('timers/promises');

var MAX_SECONDS = 7 * 24 * 60 * 60;
var RETRY_MS = [1000, 2000, 4000, 8000, 15000];

function refuse(message) { var e = new Error(message); e.status = 400; return e; }

/** A Map whose entries go after their own number of seconds. */
function expiringMap() {
  var items = new Map();
  return {
    get: function(key) {
      var e = items.get(key);
      if (!e) return null;
      if (e.until < Date.now()) { items.delete(key); return null; }
      return e.value;
    },
    set: function(key, value, seconds) { items.set(key, { value: value, until: Date.now() + seconds * 1000 }); },
    del: function(key) { items.delete(key); }
  };
}

/**
 * @param {object} [opts]
 * @param {'redis'|'memory'} [opts.store='memory']
 * @param {() => object|null} [opts.client]  the ioredis client (redis); default @xeplr/utils' cache client
 * @param {string} [opts.prefix='xfilelinks:v1']
 */
function FileLinks(opts) {
  var o = opts || {};
  this.mode = o.store === 'redis' ? 'redis' : 'memory';
  this._client = this.mode === 'redis'
    ? (typeof o.client === 'function' ? o.client : function() { return require('./cache').getClient(); })
    : function() { return null; };
  this._prefix = o.prefix || 'xfilelinks:v1';
  this._memory = expiringMap();
  this._groups = new Map();
}

/** The same choice of store as RunStore.fromEnv: XEPLR_RUNS_STORE (redis | memory). */
FileLinks.fromEnv = function(opts) {
  var asked = String(process.env.XEPLR_RUNS_STORE || '').trim().toLowerCase();
  if (asked && asked !== 'redis' && asked !== 'memory') throw new Error('XEPLR_RUNS_STORE must be redis or memory (got "' + process.env.XEPLR_RUNS_STORE + '")');
  if (!asked && cluster.isWorker) {
    throw new Error('XEPLR_RUNS_STORE is not set, and this process is one of several (a cluster worker): set it to redis, ' +
      'so a file link made in one process can be served by the others.');
  }
  return new FileLinks(Object.assign({}, opts, { store: asked || 'memory' }));
};

FileLinks.prototype._redis = function() {
  var c = this._client();
  if (!c) throw new Error('File links are kept in Redis, and there is no Redis client: set REDIS_HOST (or use store: memory in a single process).');
  return c;
};

/**
 * A link to one file. The file must exist and be absolute.
 * @param {string} file
 * @param {object} opts  { seconds (how long at most), group (closed together), name (the download's file name) }
 * @returns {Promise<string>} the token — the app puts it in its own URL
 */
FileLinks.prototype.create = async function(file, opts) {
  var o = opts || {};
  if (!file || !path.isAbsolute(file)) throw refuse('A file link needs an absolute path.');
  var st;
  try { st = fs.statSync(file); } catch (_) { throw refuse('There is no file at ' + file + '.'); }
  if (!st.isFile()) throw refuse(file + ' is not a file.');
  var seconds = Math.round(Number(o.seconds));
  if (!(seconds > 0) || seconds > MAX_SECONDS) throw refuse('A file link lasts between 1 second and 7 days (got ' + o.seconds + ').');
  var token = crypto.randomBytes(32).toString('hex');
  var record = { file: file, name: o.name || path.basename(file), group: o.group ? String(o.group) : null, until: Date.now() + seconds * 1000 };
  if (this.mode === 'memory') {
    this._memory.set(token, record, seconds);
    if (record.group) {
      if (!this._groups.has(record.group)) this._groups.set(record.group, new Set());
      this._groups.get(record.group).add(token);
    }
    return token;
  }
  var r = this._redis();
  var multi = r.multi().set(this._prefix + ':l:' + token, JSON.stringify(record), 'EX', seconds);
  if (record.group) {
    var gkey = this._prefix + ':g:' + record.group;
    multi = multi.sadd(gkey, token).expire(gkey, MAX_SECONDS);
  }
  await multi.exec();
  return token;
};

/** The link's record, or null when it is unknown, expired or closed. */
FileLinks.prototype.find = async function(token) {
  if (!/^[0-9a-f]{64}$/.test(String(token || ''))) return null;
  var record;
  if (this.mode === 'memory') record = this._memory.get(token);
  else {
    var raw = await this._redis().get(this._prefix + ':l:' + token);
    record = raw ? JSON.parse(raw) : null;
  }
  if (!record || record.until < Date.now()) return null;
  return record;
};

/** Every link of a group ends now (its work finished, failed or was stopped). */
FileLinks.prototype.closeGroup = async function(group) {
  if (!group) return 0;
  group = String(group);
  if (this.mode === 'memory') {
    var set = this._groups.get(group);
    if (!set) return 0;
    var self = this;
    set.forEach(function(t) { self._memory.del(t); });
    this._groups.delete(group);
    return set.size;
  }
  var r = this._redis();
  var gkey = this._prefix + ':g:' + group;
  var tokens = await r.smembers(gkey);
  var prefix = this._prefix;
  if (tokens.length) await r.del.apply(r, tokens.map(function(t) { return prefix + ':l:' + t; }));
  await r.del(gkey);
  return tokens.length;
};

/**
 * The route that serves links: (req, res), Express or plain http. The token
 * is req.params.token, else the last part of the path. GET and HEAD.
 */
FileLinks.prototype.handler = function() {
  var self = this;
  return function(req, res) {
    var token = (req.params && req.params.token) || String(req.url || '').split('?')[0].split('/').pop();
    self.find(token).then(function(record) {
      if (!record) return plain(res, 410, 'This link has expired.');
      sendFile(req, res, record.file, { name: record.name });
    }).catch(function(err) { plain(res, 500, 'The file could not be sent: ' + err.message); });
  };
};

function plain(res, status, text) {
  if (res.headersSent) { res.destroy(); return; }
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(text);
}

/** bytes=a-b | a- | -n, against `size`: { start, end } or null (unsatisfiable), undefined (no range). */
function rangeOf(header, size) {
  if (!header) return undefined;
  var m = /^bytes=(\d*)-(\d*)$/.exec(String(header).trim());
  if (!m || (m[1] === '' && m[2] === '')) return null;
  var start, end;
  if (m[1] === '') { var n = Number(m[2]); start = Math.max(0, size - n); end = size - 1; }
  else { start = Number(m[1]); end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1); }
  if (start > end || start >= size) return null;
  return { start: start, end: end };
}

/**
 * Send one file, whole or the part asked for (`Range`), GET or HEAD. A file
 * that is not there answers 404. Ends the read when the caller goes away.
 */
function sendFile(req, res, file, opts) {
  var o = opts || {};
  var st;
  try { st = fs.statSync(file); } catch (_) { return plain(res, 404, 'The file is no longer there.'); }
  if (!st.isFile()) return plain(res, 404, 'The file is no longer there.');
  var size = st.size;
  var headers = {
    'Accept-Ranges': 'bytes',
    'Content-Type': 'application/octet-stream',
    'Cache-Control': 'no-store',
    'ETag': '"' + size.toString(16) + '-' + Math.floor(st.mtimeMs).toString(16) + '"',
    'Content-Disposition': 'attachment; filename="' + String(o.name || path.basename(file)).replace(/[^\w.\-]/g, '_') + '"'
  };
  var range = rangeOf(req.headers && req.headers.range, size);
  if (range === null) {
    res.writeHead(416, Object.assign(headers, { 'Content-Range': 'bytes */' + size }));
    return res.end();
  }
  var start = range ? range.start : 0;
  var end = range ? range.end : size - 1;
  if (range) headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size;
  headers['Content-Length'] = size === 0 ? 0 : end - start + 1;
  res.writeHead(range ? 206 : 200, headers);
  if (req.method === 'HEAD' || size === 0) return res.end();
  var stream = fs.createReadStream(file, { start: start, end: end });
  res.on('close', function() { stream.destroy(); });
  stream.on('error', function() { res.destroy(); });
  stream.pipe(res);
}

/** A total size from Content-Range (bytes a-b/total) or the whole body's Content-Length. */
function totalOf(response, from) {
  var cr = response.headers.get('content-range');
  var m = cr && /\/(\d+)$/.exec(cr);
  if (m) return Number(m[1]);
  var len = response.headers.get('content-length');
  return len === null ? null : Number(len) + from;
}

function failure(message, extra) { return Object.assign(new Error(message), extra || {}); }

/**
 * Download `url` into `dest`, resuming after a break: what is already in
 * `dest` is kept and only the rest is asked for. Tries again after a network
 * failure or a server error (5xx), waiting a little longer each time; a
 * refusal (4xx) ends it at once — 410 says the link expired. Checks the size
 * it got against the size the server said.
 *
 * @param {string} url
 * @param {string} dest      absolute; its folder is made
 * @param {object} [opts]    { headers, signal, retries (5), fresh (start from nothing), onBytes(done, total) }
 * @returns {Promise<{ bytes: number, resumed: number }>}  resumed = how many times it carried on after a break
 */
async function download(url, dest, opts) {
  var o = opts || {};
  if (!path.isAbsolute(dest)) throw refuse('A download needs an absolute destination.');
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (o.fresh) fs.rmSync(dest, { force: true });
  var tries = o.retries === undefined ? RETRY_MS.length : o.retries;
  var resumed = 0;
  for (var attempt = 0; ; attempt++) {
    var have = fs.existsSync(dest) ? fs.statSync(dest).size : 0;
    var headers = Object.assign({}, o.headers || {});
    if (have > 0) headers.Range = 'bytes=' + have + '-';
    var response;
    try {
      response = await fetch(url, { headers: headers, signal: o.signal });
    } catch (err) {
      if (o.signal && o.signal.aborted) throw failure('Stopped', { code: 'STOPPED', stopped: true });
      if (attempt >= tries) throw failure('Could not download ' + path.basename(dest) + ': ' + (err.cause && err.cause.message || err.message), { code: 'DOWNLOAD_FAILED' });
      await wait(RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)], null, { signal: o.signal }).catch(function() {});
      resumed++;
      continue;
    }
    if (response.status === 416 && have > 0) {
      // Already whole: the server has no bytes past what is here.
      var whole = response.headers.get('content-range');
      var size = whole && /\/(\d+)$/.exec(whole);
      if (size && Number(size[1]) === have) return { bytes: have, resumed: resumed };
      fs.rmSync(dest, { force: true });
      continue;
    }
    if (response.status >= 400 && response.status < 500) {
      var text = (await response.text().catch(function() { return ''; })).slice(0, 300);
      throw failure(response.status === 410 ? 'The link to ' + path.basename(dest) + ' has expired.' : 'Could not download ' + path.basename(dest) + ': ' + response.status + (text ? ' ' + text : ''),
        { code: response.status === 410 ? 'LINK_EXPIRED' : 'DOWNLOAD_REFUSED', status: response.status });
    }
    if (response.status >= 500 || (response.status !== 200 && response.status !== 206)) {
      if (response.body) await response.body.cancel().catch(function() {});
      if (attempt >= tries) throw failure('Could not download ' + path.basename(dest) + ': the server answered ' + response.status + '.', { code: 'DOWNLOAD_FAILED', status: response.status });
      await wait(RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)], null, { signal: o.signal }).catch(function() {});
      continue;
    }
    // 200 to a Range request: the server sends it all again — start over.
    var from = response.status === 206 ? have : 0;
    var total = totalOf(response, from);
    var out = fs.createWriteStream(dest, { flags: from > 0 ? 'a' : 'w' });
    var done = from;
    var body = Readable.fromWeb(response.body);
    if (o.onBytes) body.on('data', function(chunk) { done += chunk.length; o.onBytes(done, total); });
    try {
      await pipeline(body, out);
    } catch (err) {
      if (o.signal && o.signal.aborted) throw failure('Stopped', { code: 'STOPPED', stopped: true });
      if (attempt >= tries) throw failure('Could not download ' + path.basename(dest) + ': ' + err.message, { code: 'DOWNLOAD_FAILED' });
      await wait(RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)], null, { signal: o.signal }).catch(function() {});
      resumed++;
      continue;
    }
    var got = fs.statSync(dest).size;
    if (total !== null && got < total) {
      if (attempt >= tries) throw failure(path.basename(dest) + ' came through short: ' + got + ' of ' + total + ' bytes.', { code: 'DOWNLOAD_FAILED' });
      resumed++;
      continue;
    }
    if (total !== null && got > total) throw failure(path.basename(dest) + ' came through longer than the server said (' + got + ' of ' + total + ' bytes).', { code: 'DOWNLOAD_FAILED' });
    return { bytes: got, resumed: resumed };
  }
}

FileLinks.sendFile = sendFile;
FileLinks.download = download;
FileLinks.rangeOf = rangeOf;
FileLinks.MAX_SECONDS = MAX_SECONDS;

module.exports = FileLinks;

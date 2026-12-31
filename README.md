# @xeplr/utils

**The shared server-side building blocks of xeplr apps**: sending email (SMTP, Brevo, AWS SES, Azure), a Redis cache, in-process queues, a fixed JSON response shape, rate limiting, file uploads, SMS and OTP, a client for the xeplr logs service, and the classification of SQL errors into "retry" and "don't". Plus an `isomorphic` part — status codes, messages, crypto, email normalisation — that runs in the browser as well as in Node.

Nothing here needs Redis, nodemailer or multer until you use the feature that needs it. Each is an optional peer dependency, loaded on first use.

`nodemailer` is **^10.0.13**. Versions up to 10.0.5 carry high-severity advisories — address parsing that can hang the process, mail delivered to a domain an allow-list should refuse, file and URL access that bypasses `disableFileAccess` — and an app installing 8 or 9 to satisfy an older range inherited them.

## Install

```sh
npm i @xeplr/utils
```

Uses the global `fetch` (Node 18 or later). Then install the peers for the features you use:

| feature | peer to install |
|---|---|
| `cache`, `otp`, `Queue` / `RateLimiter` / `SharedBudget` / `RunStore` with `store: 'redis'`, the email queue with `store: 'redis'` | `ioredis` |
| email, `provider: 'smtp'` (and `checkEmail` for smtp) | `nodemailer` |
| email, `provider: 'aws'` | `@aws-sdk/client-ses`, and `@aws-sdk/client-sesv2` with `nodemailer` for a message with cc, attachments or headers (an email's tracking) — install both SDKs |
| email, `provider: 'azure'` | `@azure/communication-email` |
| email, `provider: 'brevo'` | nothing — plain HTTPS |
| `FileUploader` | `multer` |
| `sms`, logger client, `respond`, helpers, `isomorphic` | nothing |

A missing `ioredis`, `nodemailer` or `multer` throws an error that names the package to install, not a bare `Cannot find module`. (`@aws-sdk/*` and `@azure/communication-email` are required directly, so for those you get Node's own error.)

## What you can require

```js
var utils = require('@xeplr/utils')
```

| export | from | what |
|---|---|---|
| `sendEmail`, `configureEmail`, `configureFromEnv`, `emailConfigFromEnv`, `smtpFromEnv`, `checkEmail`, `missingLibraries` | `lib/email` | [Email](#email) |
| `configureLogger`, `createSession`, `log`, `closeSession`, `getSessionLogs` | `lib/logger` | [Logger client](#logger-client) |
| `generateId`, `formatDbDateTime`, `mysqlDateTime` | `lib/helpers` | [Helpers](#helpers) |
| `respond`, `sanitizeError` | `lib/response` | [Responses](#responses) |
| `cache` | `lib/cache` | [Cache](#cache) |
| `Queue` (with `Queue.SqlQueue`) | `lib/queue` | [Queue](#queue) |
| `classifySqlError`, `isRetryableSqlError` | `lib/sql-error` | [SQL errors](#sql-errors) |
| `FileUploader` | `lib/fileUploader` | [File uploads](#file-uploads) |
| `FileLinks` | `lib/fileLinks` | [File links](#file-links) |
| `RateLimiter` | `lib/rateLimiter` | [Rate limiting](#rate-limiting) |
| `SharedBudget` | `lib/sharedBudget` | [Shared budget](#shared-budget) |
| `RunStore`, `RunRegistry` | `lib/runStore`, `lib/runRegistry` | [Shared runs](#shared-runs) |
| `isInternalHost` | `lib/hostGuard` | [Host guard](#host-guard) |
| `sms` | `lib/sms` | [SMS](#sms) |
| `otp` | `lib/otp` | [OTP](#otp) |
| `totp` | `lib/totp` | [Authenticator codes](#authenticator-codes-totp) |
| `slack` | `lib/slack` | [Slack](#slack) |

Subpaths, from the package's `exports` map — these and no others:

| subpath | |
|---|---|
| `@xeplr/utils/isomorphic` | [Isomorphic](#isomorphic) — browser and Node |
| `@xeplr/utils/isomorphic/crypto` | `encrypt`, `decrypt`, `encryptSplit`, `decryptSplit` |
| `@xeplr/utils/isomorphic/countries` | `COUNTRIES` |
| `@xeplr/utils/isomorphic/states` | `STATES`, `STATES_IN` |
| `@xeplr/utils/lib/cache` | same object as `utils.cache` |
| `@xeplr/utils/lib/email` | the email exports above, plus `getDeadLetterQueue` and `replayDeadLetters` (not on the root) |
| `@xeplr/utils/lib/fileUploader` | `FileUploader` |
| `@xeplr/utils/lib/fileLinks` | `FileLinks` (with `.download`, `.sendFile`) |
| `@xeplr/utils/lib/helpers` | `generateId`, `formatDbDateTime`, `mysqlDateTime` |
| `@xeplr/utils/lib/logger` | the logger client |
| `@xeplr/utils/lib/otp` | `configureOtp`, `requestOtp`, `verifyOtp`, `cancelOtp` |
| `@xeplr/utils/lib/queue` | `Queue` (also `.Queue`, `.SqlQueue`, `.classifySqlError`) |
| `@xeplr/utils/lib/rateLimiter` | `RateLimiter` |
| `@xeplr/utils/lib/sharedBudget` | `SharedBudget` |
| `@xeplr/utils/lib/runStore` | `RunStore` |
| `@xeplr/utils/lib/runRegistry` | `RunRegistry` |
| `@xeplr/utils/lib/hostGuard` | `isInternalHost`, `internalReason` |
| `@xeplr/utils/lib/response` | `respond`, `sanitizeError` |
| `@xeplr/utils/lib/sms` | `register`, `setDefault`, `send`, `getProviders` |
| `@xeplr/utils/lib/totp` | `newSecret`, `codeAt`, `verify`, `otpauthUrl` |
| `@xeplr/utils/lib/slack` | `create`, `webhook`, `SlackError`, `SAY`, `SAY_WEBHOOK` |

`lib/sql-error` has no subpath: take `classifySqlError` from the root or from `lib/queue`.

## Cache

Redis, through `ioredis`. JSON values with a TTL.

```js
var { cache } = require('@xeplr/utils')

cache.configureCache({ keyPrefix: 'myapp:' })        // optional — env is read without it

await cache.set('access:user:42', { roles: ['admin'] }, 600)   // TTL in seconds; default 300
await cache.get('access:user:42')                   // the value, or null
await cache.del('access:user:42')
await cache.delPattern('access:user:*')             // SCAN + DEL, never KEYS
await cache.disconnectCache()                       // on shutdown
```

| variable | default |
|---|---|
| `REDIS_HOST` | `127.0.0.1` |
| `REDIS_PORT` | `6379` |
| `REDIS_PASSWORD` | none |
| `REDIS_DB` | `0` |
| `REDIS_PREFIX` | `xeplr:` |

`configureCache(config)` takes `host`, `port`, `password`, `db`, `keyPrefix`, `defaultTTL` (300), `maxRetriesPerRequest` (3), `enableOfflineQueue` (true), `lazyConnect` (true); anything not given comes from the variables above. Calling it again disconnects the current client. The client is created, and connects, on first use — requiring the module opens nothing. It reconnects with backoff (up to 3 s apart) and gives up after 10 attempts.

### Every app sets its own `REDIS_PREFIX`

**Every key is written under a prefix: `config.keyPrefix`, else `REDIS_PREFIX`, else `xeplr:`.** Set `REDIS_PREFIX` for each app (`REDIS_PREFIX=myapp:`).

Why: apps that share one Redis and all keep the default write into the same `xeplr:` namespace, so each reads — and `delPattern` deletes — the others' keys. A cached permission set from one app is then served by another. `@xeplr/auth` therefore requires `REDIS_PREFIX` and refuses `xeplr:`.

The prefix applies to everything that goes through this client, not only `cache.get/set`: the Redis stores of `Queue` and `RateLimiter`, the email queue, and `otp` all use it.

`delPattern(pattern)` matches under the prefix the client really uses, wherever it came from. Before 1.0.11 it used only `configureCache`'s `keyPrefix`, so when the prefix came from `REDIS_PREFIX` or the default, pattern deletes matched nothing and silently did nothing.

### Cache failures never throw

`get`, `set`, `del` and `delPattern` swallow every error: Redis down, a timeout, bad JSON — even `ioredis` not being installed. `get` then returns `null`; the others return as if they had worked. The cache is treated as optional: a request falls through to the database rather than failing. The cost is that a misconfigured cache is invisible — check Redis separately if you depend on it (see `otp` below). `disconnectCache()` and `getClient()` (the raw `ioredis` client) do throw.

## Email

One `sendEmail` for four providers.

```js
var { configureFromEnv, sendEmail } = require('@xeplr/utils')

configureFromEnv()     // true if EMAIL_PROVIDER is set
await sendEmail(['a@x.com'], 'Welcome', '<p>Hello</p>', ['cc@x.com'], ['/tmp/invoice.pdf'])
```

`sendEmail(to, subject, html, cc?, attachments?)` — `to` a string or an array, `cc` an array, `attachments` an array of **file paths** (read from disk, named by their basename).

`extra`, the sixth argument, is `{ text, headers }`: a plain-text part beside the HTML, and mail headers such as `List-Unsubscribe` / `List-Unsubscribe-Post` (one-click unsubscribe, which Gmail and Yahoo ask of bulk mail). Every provider sends both. Only `X-…` headers and `List-Unsubscribe`, `List-Unsubscribe-Post`, `List-Id`, `Reply-To`, `References`, `In-Reply-To`, `Precedence`, `Auto-Submitted` are accepted — a header that re-addresses a mail (`To`, `Bcc`, `From`) is refused, and so is a value with a line break. Without a queue it resolves when the provider accepted the message and throws when it did not.

### Configuring

| call | does |
|---|---|
| `configureEmail(config)` | `{ provider: 'smtp' \| 'brevo' \| 'aws' \| 'azure', smtp?, brevo?, aws?, azure?, useQueue?, … }` |
| `configureFromEnv()` | `configureEmail(emailConfigFromEnv())`; returns `false` and changes nothing when `EMAIL_PROVIDER` is unset |
| `emailConfigFromEnv()` | builds that config from env without applying it; `null` when `EMAIL_PROVIDER` is unset |
| `smtpFromEnv()` | just the `smtp` block, from the `SMTP_*` variables |

Without any configure call, a send reads env on each send (`EMAIL_PROVIDER` defaulting to `smtp`), but only the basic variables: `SMTP_HOST/PORT/USER/PASS/FROM`, the `AWS_*`, `AZURE_*` and `BREVO_*` ones — not `SMTP_SECURE`, `SMTP_OPTIONS` or the other extended SMTP settings.

**`emailConfigFromEnv` / `configureFromEnv` fill in the `smtp` and `brevo` blocks only.** For `aws` or `azure`, pass the block to `configureEmail` yourself — a config set with `configureFromEnv` and `EMAIL_PROVIDER=aws` has no `aws` block, and the send fails.

```js
configureEmail({ provider: 'aws', aws: { region, accessKeyId, secretAccessKey, from } })
```

Write `EMAIL_PROVIDER` in lower case: `emailConfigFromEnv` compares it exactly.

### SMTP

| variable | |
|---|---|
| `SMTP_HOST` | required |
| `SMTP_PORT` | `587` |
| `SMTP_USER`, `SMTP_PASS` | auth; omitted when neither is set |
| `SMTP_FROM` | the From address — required |
| `SMTP_SECURE` | implicit TLS. Unset: `true` on port 465, else `false` (STARTTLS) |
| `SMTP_REQUIRE_TLS`, `SMTP_IGNORE_TLS` | |
| `SMTP_TLS_REJECT_UNAUTHORIZED`, `SMTP_TLS_SERVERNAME` | into `tls` |
| `SMTP_NAME` | EHLO/HELO name |
| `SMTP_AUTH_METHOD` | |
| `SMTP_CONNECTION_TIMEOUT`, `SMTP_GREETING_TIMEOUT`, `SMTP_SOCKET_TIMEOUT` | milliseconds |
| `SMTP_POOL`, `SMTP_MAX_CONNECTIONS`, `SMTP_MAX_MESSAGES` | |
| `SMTP_DEBUG` | nodemailer debug logging |
| `SMTP_OPTIONS` | JSON object of any other nodemailer transport options |

Booleans accept `1/true/yes/on` and `0/false/no/off`. **A setting left unset is left out of the transport**, so nodemailer's own default applies rather than one this library picked.

`SMTP_OPTIONS` is the escape hatch for what a particular server needs and the list above does not name (`dkim`, `proxy`, `tls.ciphers`). It is merged last, so it overrides the named settings; its `tls` is merged into the `tls` from `SMTP_TLS_*` instead of replacing it. **Invalid JSON, or JSON that is not an object, throws** — a typo that silently dropped the one option the server needed would show up later as a refused connection, or as an unencrypted send that looked fine.

```sh
SMTP_OPTIONS='{"dkim":{"domainName":"example.com","keySelector":"s1","privateKey":"..."}}'
```

### Brevo, AWS SES, Azure

| provider | variables |
|---|---|
| `brevo` | `BREVO_API_KEY`, `BREVO_FROM_EMAIL`, `BREVO_FROM_NAME` |
| `aws` | `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SES_FROM` |
| `azure` | `AZURE_COMMUNICATION_CONNECTION_STRING`, `AZURE_EMAIL_FROM` |

`aws` sends through SES `SendEmail`; a message with cc or attachments is built as a raw MIME message by nodemailer and sent through SES v2. `azure` waits for the send operation to complete.

### Checking email at startup: `checkEmail`

```js
var r = await checkEmail({ timeoutMs: 5000 })   // { ok, provider, detail }
// { ok: true,  provider: 'smtp', detail: 'smtp.example.com:587, connected' }
// { ok: false, provider: null,   detail: 'not configured (EMAIL_PROVIDER is not set)' }
```

Can this process send email? **Never throws, never sends a message.** It checks the config given to `configureEmail`, else the one `emailConfigFromEnv` builds.

| provider | checks |
|---|---|
| `smtp` | `SMTP_HOST` and `SMTP_FROM` set, then connects and authenticates (nodemailer `verify`) **with the same transport options a real send uses**, `SMTP_OPTIONS` included — so a passing check means the same connection a send makes. Gives up after `timeoutMs` (default 5000) rather than hanging startup |
| `brevo` | key and from address set, then asks Brevo's `/v3/account` whether the API key is accepted |
| `aws`, `azure` | the settings are present **and the provider's library is installed** (`aws`: `@aws-sdk/client-ses` and `@aws-sdk/client-sesv2`; `azure`: `@azure/communication-email`); the service is not contacted. These are optional peers that npm never installs: an app that picks the provider lists them itself. Before this check, an app with `EMAIL_PROVIDER=aws` and no SDK crashed on its first email. A send with a setting missing is refused naming it (`Email is set to aws but AWS_REGION is not set`, code `EMAIL_NOT_SET_UP`). `test/email-aws.test.js` sends through the real SES clients to a local stand-in (`AWS_ENDPOINT_URL`) |

`detail` names the missing setting or the failure (`SMTP_HOST is not set`, `nodemailer is not installed (npm install nodemailer)`, `@aws-sdk/client-ses is not installed — add to the app: npm install @aws-sdk/client-ses`, `Brevo refused the API key (401)`). `@xeplr/auth` prints it in its startup banner and, while it fails, refuses invites, activation links and password resets with "email is not set up" instead of crashing on the send. `missingLibraries(provider)` gives the list on its own.

### Queue, retries, dead letters

```js
configureEmail({
  provider: 'smtp', smtp: smtpFromEnv(),
  useQueue: true,
  maxRetries: 3,                   // attempts per message
  retryIntervalInSeconds: 60,      // how often the queue is processed
  store: 'redis',                  // or 'memory' (default)
  redisKey: 'xeplr:queue:email',   // default; stored under the cache prefix
  deadLetterKey: 'xeplr:queue:email:dead'
})
```

With `useQueue`, `sendEmail` only enqueues and resolves at once — a failure never reaches the caller; it is logged with `console.error`. The queue is processed every `retryIntervalInSeconds`. A failed send is put back on the queue with its attempt count; after `maxRetries` attempts the message goes to the dead-letter queue with `error` and `failedAt`.

Note: a message put back is picked up again in the same pass, so its retries follow each other immediately rather than `retryIntervalInSeconds` apart. The interval delays the first attempt, not the retries.

With `store: 'memory'` queued and dead messages are lost on restart; `'redis'` keeps them. Attachments are stored as paths, so the files must still exist when the message is sent.

```js
var { getDeadLetterQueue, replayDeadLetters } = require('@xeplr/utils/lib/email')

await getDeadLetterQueue().list()     // what failed
await replayDeadLetters()             // drains it and sends each again; returns the count
```

## Responses

Every xeplr API answers in one shape, so the UI reads every response the same way.

```js
var { respond } = require('@xeplr/utils')
var { HTTP, STATUS } = require('@xeplr/utils/isomorphic')

respond(res, HTTP.OK, STATUS.SUCCESS, 'success', { dataArray: orders })
respond(res, HTTP.OK, STATUS.UPDATED, 'updated', { updatedIds: [id] })
respond(res, HTTP.BAD_REQUEST, STATUS.BAD_REQUEST, 'bad_request', { error: err })
```

```json
{ "code": "SUCCESS", "message": "Success", "error": null, "dataArray": [], "updatedIds": [], "sessionId": null }
```

`respond(res, httpCode, statusCode, messageKey, options?)`:

| field | from |
|---|---|
| `code` | `statusCode` |
| `message` | `options.message`, else `msg(messageKey)` in the current language (the key itself if it is not in `MESSAGES`) |
| `error` | `sanitizeError(options.error)` — `{ name, message, ...own properties }`, **never the stack**; `null` without one |
| `dataArray` | `options.dataArray`, else `[]` |
| `updatedIds` | `options.updatedIds`, else `[]` |
| `sessionId` | `req.sessionId`, else `null` |
| `pagination` | `options.pagination`, only when given |

It calls `res.status(httpCode).send(body)` — an Express response.

## Helpers

| | |
|---|---|
| `generateId()` | 24 random hex characters (12 bytes from `crypto.randomBytes`) |
| `formatDbDateTime(date?)` | `date.toISOString()`, now without a date |
| `mysqlDateTime` | the same function, kept for old callers |

## Queue

A small in-process queue that hands each item to an `action`.

```js
var { Queue } = require('@xeplr/utils')

var q = new Queue({
  action: async (item) => { await deliver(item) },
  autoIntervalInSeconds: 10,   // process every 10 s; 0 = only when you call flushQueue()
  maxEmptyTicks: 6,            // pause after 6 empty ticks; 0 = never
  store: 'memory',             // or 'redis' (ioredis; list at redisKey, under the cache prefix)
  redisKey: 'myapp:jobs'       // default 'xeplr:queue:default'
})

q.addToQueue({ id: 1 })        // resumes a paused queue
await q.flushQueue()           // process everything now, one at a time
await q.list(); await q.clear(); await q.drain()   // drain removes and returns all items
q.pause(); q.resume(); q.stop()
```

**Catch errors inside `action`.** One that throws ends the pass with the item already removed; on an `autoIntervalInSeconds` tick the rejection is unhandled (by default Node exits) and no further tick is scheduled, so the queue stops. Timers are `unref`'d, so a queue never keeps the process alive.

### SqlQueue

`Queue.SqlQueue` is a separate in-memory worker pool for executing SQL, used by the data-movement uploader. Every item belongs to a `movementId`; `abort(movementId)` drops that movement's queued items without touching others.

```js
var { SqlQueue } = require('@xeplr/utils').Queue

var sq = new SqlQueue({
  executor: async (item, conn) => { /* run item.sql on conn */ },
  connections: { target: encryptedString },   // or a plain config object
  encryptionKey: process.env.ENCRYPTION_KEY,   // decrypts string connections (isomorphic/crypto)
  concurrency: 4, maxAttempts: 3, retryDelaysMs: [5000, 15000, 45000],
  maxConsecutiveDrops: 5, maxMemoryMB: 200,
  onErrorTable: ({ item, error, rowNum, reason, errorCode, errorKind, attempts }) => {},
  onMovementAbort: ({ movementId, reason }) => {}
})

await sq.addToQueue({ movementId, connection: 'target', meta: { rows, rowCount: rows.length, rowsToSql } })
await sq.drain()
sq.stats(movementId)   // { queued, inFlight, completed, dropped, statements, statementsDropped, aborted, … }
```

- `addToQueue` waits while queued items exceed `maxMemoryMB`, and continues below 75% of it.
- On a failure, `errorExecutor` (optional) decides `retry`, `bisect` (split `meta.rows` in half and queue both), `error-table`, `drop` or `fatal` (abort the movement). `maxConsecutiveDrops` drops in a row also abort it.
- The default decision: a **deterministic** error ([SQL errors](#sql-errors)) bisects, or goes to the error table, straight away; anything else is retried with `retryDelaysMs` and bisected on the last attempt. Why: a NOT NULL violation fails the same way every time, and waiting out the backoff before accepting that cost 105 seconds on a 1000-row movement.
- `completed` and `dropped` count **rows** (`meta.rowCount`, 1 without it); `statements` / `statementsDropped` count statements.

## SQL errors

Should the same statement be sent again?

```js
var { classifySqlError, isRetryableSqlError } = require('@xeplr/utils')

classifySqlError(err)   // { retryable, kind: 'transient' | 'deterministic' | 'unknown', code, dialect }
```

One function covers Postgres, MySQL and SQL Server, because each driver's native error identifies itself:

| dialect | read from | deterministic (not retryable) | transient |
|---|---|---|---|
| postgres | `err.code`, the SQLSTATE class | `22` data, `23` constraint, `42` syntax / no such column, `3F`, `0A` | `08` connection, `40` deadlock / serialization, `53` resources, `57`, `58` |
| mysql | `err.errno` (and client codes like `PROTOCOL_CONNECTION_LOST`) | null, duplicate, bad value, unknown column / table, foreign key … | too many connections, lock wait, deadlock, server gone away … |
| mssql | `err.number` | 515, 547, 2601, 2627, 245, 8152 … | 1205 deadlock, 1222, Azure 40501 / 40613 … |
| any | Node socket codes | | `ECONNRESET`, `ECONNREFUSED`, `ETIMEDOUT`, … |

**Anything not recognised is `unknown` and retryable.** Wrongly retrying a deterministic error costs time; wrongly dropping a transient one loses rows. `code` is the database's own identifier as a string, for log lines.

## File uploads

Multer disk storage behind an auth check, as Express middleware.

```js
var { FileUploader } = require('@xeplr/utils')

var uploader = new FileUploader({
  auth: async (req) => Boolean(req.user),        // falsy or a throw → 401
  allowedTypes: ['image/*', 'application/pdf'],  // default ['*']
  maxSize: 5 * 1024 * 1024,                      // bytes; default 5 MB
  // destination: omitted → the requester's own uploads/ under XEPLR_DATA_DIR
})

app.post('/upload', uploader.single('file'), (req, res) => res.json(req.file))
// uploader.array('files', 10), uploader.fields([{ name: 'avatar', maxCount: 1 }])
```

**With no `destination`, a file lands in the requesting tenant's own `uploads/` folder** under `XEPLR_DATA_DIR` (`@xeplr/db`'s `dataDir`, an optional peer) — never one folder for every company, which is what `UPLOAD_DIR` and `./uploads` were (2.0.0). A request with no tenant is refused (400); with no destination named and `@xeplr/db` not installed, Node's own "Cannot find module '@xeplr/db'" says so. A named folder is created when the uploader is. Files are saved as `generateId()` plus the original extension — never the uploaded name. Errors answer JSON: 401 unauthorised, 413 `File too large`, 400 `File type not allowed: <type>`, an error's own 4xx `status` when it carries one, 500 otherwise.

**A folder per request:** `destination` may be a function, `(req) => folder` (or a promise of one). It is asked for each upload and the folder is made if missing, so each file lands where that request belongs: for example, the tenant's own folder, `destination: () => require('@xeplr/actions').dataDir.resolve('uploads')`. A function that throws refuses the upload with its message and status, and nothing is written. **It is asked while the request is being handled, before the file is read** — so a function reading the request's tenant from AsyncLocalStorage (as the default does) always finds it. Multer reads the file later, as its bytes arrive; asked then, a file whose bytes came after the middleware ran was read outside the request's context and refused as "no tenant" at random (fixed in 2.0.2 and 1.1.1).

## File links

A file on this server handed to another machine by a **link that expires**, and a **download that resumes** where it broke off. For work that crosses machines without a shared folder: an app prepares files for a job, gives each one a link, and the other machine downloads them. AutoML's model server pulls a training's rows this way and BI pulls the results back; an export or a backup can be handed out the same way.

```js
var { FileLinks } = require('@xeplr/utils')

var links = FileLinks.fromEnv()                 // the store runs use: XEPLR_RUNS_STORE (redis | memory)
app.get('/public/files/:token', links.handler()) // mount once, as a PUBLIC path: the token is the credential

var token = await links.create('/abs/path/job.json', { seconds: 3600, group: runId, name: 'job.json' })
// hand out base + '/public/files/' + token
await links.closeGroup(runId)                    // the work ended, however it ended: all its links die

// on the other machine
await FileLinks.download(url, '/abs/dest/job.json', { headers, signal, onBytes: (done, total) => {} })
```

- **The link is the only credential**: 64 hex characters of randomness. It lasts until its `seconds` (at most 7 days) or until its `group` is closed, whichever comes first. Serve it over HTTPS.
- **A link lasts as long as its work, not one use.** Resuming a broken download means asking for the same link again from the byte it reached (`Range`), so a one-use link would make resuming impossible. Each link still covers one file only; close its group when the work ends.
- **Several processes need `XEPLR_RUNS_STORE=redis`** (a link made by one worker is served by another). `fromEnv()` refuses an unset store in a cluster worker, as `RunStore.fromEnv()` does.
- **Serving** (`handler()`, or `FileLinks.sendFile(req, res, file)` for a route of your own): GET and HEAD, whole (200) or the part asked for (206, `bytes=a-b`, `a-`, `-n`; 416 past the end). An unknown, expired or closed link answers **410** "This link has expired."; a file that has gone, 404. Paths are absolute and never come from the request; the file is checked again at every request.
- **`download(url, dest, opts)`** keeps what is already in `dest` and asks only for the rest. A network failure or a 5xx is tried again (1, 2, 4, 8, 15 s; `retries` to change how many); a 4xx ends it at once (410 → `LINK_EXPIRED`, others `DOWNLOAD_REFUSED`). A server that ignores `Range` sends it all again and the file starts over. The size it got is checked against the size the server said. `signal` stops it (`STOPPED`); `fresh: true` starts from nothing. Returns `{ bytes, resumed }`.

## Rate limiting

```js
var { RateLimiter } = require('@xeplr/utils')

app.use('/auth/login', new RateLimiter({
  windowInSeconds: 60, max: 10,
  store: 'redis',                    // or 'memory' (default) — per process
  keyFn: (req) => req.ip,            // default
  message: 'Too many attempts'
}).middleware())
```

Fixed window per key. Sets `X-RateLimit-Limit`, `X-RateLimit-Remaining` and `X-RateLimit-Reset`; over the limit it answers 429 `{ error: message }` with `Retry-After`. The Redis store keys are `xeplr:ratelimit:<key>` under the cache prefix. **If the limiter itself fails (Redis down), the request is let through** — a broken limiter must not take the API down.

### As a lockout: only failures count

For sign-in, where a right password must never count against anyone, call it yourself instead of mounting `middleware()`:

```js
var perEmail = new RateLimiter({ windowInSeconds: 900, max: 5 })   // 'memory' or 'redis', as above

var wait = await perEmail.lockedFor('email:' + email)   // seconds left, 0 = may try
if (wait) return res.status(429).json({ error: 'Try again in ' + Math.ceil(wait / 60) + ' minutes' })
if (wrong) await perEmail.fail('email:' + email)        // → { count, lockedFor }; the max-th failure locks
else await perEmail.reset('email:' + email)
```

The window starts at the first failure; `max` failures within it lock the key until the window ends. **Here a broken store throws** rather than letting the attempt through: a sign-in that cannot count its failures must refuse, not stop counting. With `store: 'redis'` every process shares the count.

## Shared budget

Take part of a total, wait your turn while it is not there, give it back after. Built for the memory of AutoML's Python runs (each run takes the memory it may use, and the server never runs more than the total at once), but it shares out any amount of anything.

```js
var { SharedBudget } = require('@xeplr/utils')
var budget = new SharedBudget({ name: 'ml-memory', total: 8192, store: 'redis' })

var lease = await budget.acquire(2048, {
  signal,                                        // stops the wait (code STOPPED)
  onWait: ({ amount, inUse, total, ahead }) => log('waiting for memory: ' + inUse + ' of ' + total + ' MB in use, ' + ahead + ' ahead')
})
try { /* … */ } finally { await lease.release() }
```

- **First come, first served.** Whoever asked first is next, so a big request is never starved by small ones that would each have fitted.
- **`store: 'redis'`** is one budget for every process on the same Redis and `REDIS_PREFIX`, such as several API workers or several servers. The take is one atomic Lua script, so two processes never both take the last of it. **`store: 'memory'`** (the default) is one process's own.
- **Nothing is held by the dead.** A lease and a place in the queue expire after `leaseSeconds` (default 30) unless renewed, and a live holder renews its own on an unref'd timer. A crashed process's share comes back by itself.
- **More than the whole total** is refused at once (`BUDGET_TOO_LARGE`): it could never be given. An amount of 0 or less: `BUDGET_BAD_AMOUNT`.
- `budget.inUse()`: how much every holder has taken right now. `pollMs` (default 500): how often a waiting request asks again.

## Shared runs

Work that takes minutes (an import, a report query, an export) answers its request at once with a run id, and the page follows the run: how far it has got, its result, ✕. Once an app runs **several processes** (Node's cluster, or several servers behind one address), the follow-up and the ✕ can land on a process that did not start the run. Kept in that one process's memory, the run then reads "not found" and the ✕ does nothing — silently.

`RunRegistry` runs work in the background and lets any process follow it and stop it. The work and its stop switch stay where it runs; what it says about itself is kept in a `RunStore` every process reads, and a stop is sent to whichever process has the work.

```js
var { RunStore, RunRegistry } = require('@xeplr/utils')

var runs = new RunRegistry({ name: 'imports', store: RunStore.fromEnv(), idPrefix: 'imp_' })

var id = runs.start(async function(onProgress, signal) {
  // ...the work: onProgress(anything) as it goes, stop when signal.aborted
  return result
}, { userId: req.user.id, kind: 'import', timeLimitMs: 60 * 60 * 1000, onChange: function(view) { /* tell the page's event stream */ } })

await runs.view(id, req.user.id)   // { id, kind, status, progress, result, error, startedAt, finishedAt } | null — from any process
await runs.stop(id, req.user.id)   // true if it was running, wherever it runs
```

- `status`: `running`, `complete`, `error` or `stopped`. A run is shown to, and stopped by, only the person who started it (`userId`; `7` and `'7'` are the same person).
- `onChange(view)` hears the run at most once a second while it runs and once when it ends, in the process doing the work — where an app tells its event stream (SSE). The same moments write the shared record.
- `timeLimitMs` stops it, with `timeLimitMessage` (or "Stopped after N minutes, its time limit.") as its error.
- A finished run is kept `keepMs` (default an hour) for its page to read the ending.
- A run's work dies with its process; its record then reads `running` until `RunStore.RUNNING_SECONDS` (2 hours). A run's own time limit should be far shorter. The durable account of the work is the app's own (an import's record), never this.

**Which store — `XEPLR_RUNS_STORE`.** `RunStore.fromEnv()` reads it:

| `XEPLR_RUNS_STORE` | |
|---|---|
| `memory` | this process only. Right for one process, and for tests |
| `redis` | every process using the same Redis and prefix. Uses this package's Redis connection (`REDIS_HOST`, `REDIS_PORT`, `REDIS_PASSWORD`, `REDIS_DB`, `REDIS_PREFIX`, see [Cache](#cache)); needs `ioredis` |
| unset | `memory` in a single process. **In a cluster worker it refuses to start**, naming the setting: runs in one worker's memory cannot be seen or stopped from the others, and nothing else would say so. Several servers that are not a Node cluster cannot be detected: set `redis` there |

`new RunStore({ store: 'redis', client: function() { return myRedis; }, prefix: 'xruns:v1:my-app' })` uses another Redis client (an app that keeps its runs in its own Redis), and a prefix per app when apps share a Redis.

**`RunStore` on its own** is the lower level, for an app with its own idea of a run:

| | |
|---|---|
| `save(record, seconds)` / `load(id)` | what a run says about itself, `record.id` required. A record over `MAX_SHARED_BYTES` (16 MB gzipped) is kept without its `result`, marked `tooLargeToShare` — read elsewhere it says "run it again", never a wrong answer |
| `requestStop(kind, id, message, extra)` / `onStop(handler)` | a stop heard by every process; the one with the work stops it. `listening()` resolves once this process hears them |
| `claim(name, seconds)` / `release(name)` | one at a time across processes: `true` if this caller has it, `false` if anyone has |
| `rememberFinal(userId, event)` / `recentFinals(userId)` | how a run ended, kept a minute, for an event stream that connects late |
| `getJson(name, fallback)` / `setJson(name, value, seconds)` | a small value of the app's own |
| `key(...parts)`, `client()`, `available()`, `close()` | |

Redis mode with no client is a no-op (`save` → `false`, `load` → `null`): a single process's behaviour. A Redis error is warned about, never thrown — the work goes on.

Tested in `test/run-registry.test.js`: two real Node processes on one Redis — a run started in one is seen, with its progress, and stopped from the other with its reason; nobody else sees or stops it; a finished run's result is read across; then the memory store, the time limit, `fromEnv`'s refusal in a cluster worker, and the store's records, claims, finals and stop channel.

## Host guard

For an app that lets its users name a server to connect to (a database login, an API's base URL) while running on a server of its own. A user who may type any host may type ours: `localhost`, our private address, the cloud's metadata address. They would then reach a database or service that was never theirs, with whatever trust our own machine is given.

```js
var { isInternalHost } = require('@xeplr/utils')
var found = await isInternalHost(login.host)   // { internal, resolved, addresses, reason }
if (found.internal) throw new Error('That server is this one (' + found.reason + ').')
```

**Internal** means any address the name stands for is this machine (loopback `127.0.0.0/8` and `::1`, `0.0.0.0`/`::`, or an address of one of its own network interfaces), a private network (`10/8`, `172.16/12`, `192.168/16`, `100.64/10`, `fc00::/7`) or link-local (`169.254/16`, where the cloud metadata service answers, and `fe80::/10`). `localhost` and `*.localhost` are internal by name. IPv4 written inside IPv6 (`::ffff:127.0.0.1`) is judged as IPv4.

A name is resolved and is internal if **any** of its addresses is, so a public name that answers `127.0.0.1` is caught. A name that does not resolve gives `resolved: false`, not `internal`: the caller decides, and refusing is the safe choice before a connection. Checking when a connection is saved is not enough on its own, because a public name can later be pointed at `127.0.0.1`. Check again just before connecting. `internalReason(ip)` gives the reason for one address, or `null`.

Tested in `test/host-guard.test.js`, with real DNS: `localhost`, a public name that answers loopback (`localtest.me`), a public name, and one that does not resolve.

## SMS

A registry of HTTP-API providers described as data — no provider SDKs.

```js
var { sms } = require('@xeplr/utils')

sms.register('twilio', {
  params: { accountSid: 'AC…', authToken: '…', from: '+15550000000' },
  actions: {
    send: {
      url: 'https://api.twilio.com/2010-04-01/Accounts/{{accountSid}}/Messages.json',
      method: 'POST', contentType: 'form',
      auth: { user: '{{accountSid}}', password: '{{authToken}}' },
      body: { From: '{{from}}', To: '{{to}}', Body: '{{message}}' }
    }
  }
})
sms.setDefault('twilio')

await sms.send({ to: '+91…', message: 'Hello' })              // default provider, action 'send'
await sms.send('twilio', { to: '+91…', message: 'Hello' })    // action 'send'
await sms.send('kaleyra', 'otp', { to: '+91…', message: '…' }) // a named action
```

- `{{name}}` placeholders in `url`, `headers`, `auth` and `body` come from the provider's `params` merged with the send's.
- `contentType`: `json` (default) or `form`. `auth` is HTTP Basic.
- `before: ['auth']` runs other actions first; their `extract: { token: 'data.token' }` copies values from the response into the params — for providers that issue a token per session.
- Returns `{ success, messageId, raw }` or `{ success: false, error, raw }`; `parseResponse(raw, result)` on the provider replaces that. An unknown provider or action throws.

## OTP

Short-lived codes in Redis, delivered through `sms`.

```js
var { otp } = require('@xeplr/utils')

otp.configureOtp({ provider: 'twilio', codeLength: 6, ttlSeconds: 300, maxAttempts: 5,
  message: (code) => 'Your code is ' + code })

await otp.requestOtp('+91…')             // { sent: true }; throws if the SMS failed
await otp.requestOtp('login:' + userId, { to: '+91…' })                  // keyed by something else, texted to this number
await otp.requestOtp('login:' + userId, { send: (code) => mailIt(code) }) // delivered your way — an email, say
await otp.cancelOtp('login:' + userId)   // forget a code before it is used
await otp.verifyOtp('+91…', '482913')    // { success: true } | { success: false, reason: 'expired' | 'invalid' | 'too_many_attempts' }
```

The code is stored at `otp:<identifier>` (under the cache prefix) with the TTL as its expiry — no table, no cleanup job. Codes are generated with `crypto.randomInt` and are single-use. `maxAttempts` wrong guesses delete the code; a wrong guess resets the TTL, so the real limit is the attempt count, not the time. Without `provider`, the `sms` default is used. With `send`, no SMS is sent: your function delivers the code, and if it throws the code is forgotten and the error passed on — so an emailed code and a texted one expire and count wrong tries alike. Spaces in a typed code are ignored.

Because [cache errors are swallowed](#cache-failures-never-throw), with Redis unreachable `requestOtp` still sends the SMS and every `verifyOtp` answers `expired`.

## Authenticator codes (`totp`)

The six digits an authenticator app (Google Authenticator, 1Password, …) shows, RFC 6238: 30-second steps, SHA-1, six digits. Node's `crypto` only: no Redis, no SMS, nothing stored but the secret. Not the same as `otp` above, which sends a code by SMS.

```js
var { totp } = require('@xeplr/utils')

var secret = totp.newSecret()                                   // base32; keep it with the user
totp.otpauthUrl(secret, 'ops@xeplr.com', 'Xeplr Monitor')       // otpauth://… for the app, as a QR code or pasted
totp.verify(secret, '287 082')                                  // true | false — now, or one step either side
totp.codeAt(secret, Math.floor(Date.now() / 30000))             // the code for a step (tests, scripts)
```

One step either side is accepted, for a phone whose clock is a little off. The comparison is constant-time. A typed code may contain spaces.

## Slack

Post a message as a Slack bot, list the channels it can post in, check its
token — Slack's Web API with the bot's token (`xoxb-…`).

```js
const { slack } = require('@xeplr/utils')
const bot = slack.create({ token: 'xoxb-…' })

await bot.post({ channel: 'C0123', text: 'Order 42 delivered', blocks }, { signal })   // → { channel, ts }
await bot.channels({ signal })   // → [{ id, name, isPrivate, isMember }], A→Z, every page
await bot.check({ signal })      // → { team, teamId, botName, botId }
```

- **Slow down (HTTP 429)** is waited out for as long as Slack's `Retry-After`
  says, up to 30 s; a 5xx or a failed connection is tried again after 1, 2,
  4 s (`retries`, default 3). Any other answer is final.
- **A refusal is a `SlackError`** with Slack's `code` (`not_in_channel`,
  `invalid_auth`, `missing_scope`…) and a message that says what to do
  ("The bot is not in that channel. Invite it there: /invite @your-bot.").
- **`signal`** stops the request and any wait; each request also has its own
  time limit (`timeoutMs`, 15 s).
- **Scopes the Slack app needs:** `chat:write`, `chat:write.public` (any public
  channel without joining), `channels:read` and `groups:read` (the channel list).
- `endpoint` points it at a local server in tests; production never sets it.
- The message itself — `text`, `blocks`, `attachments` — is what
  `@xeplr/ui-factory/model`'s `fillSlack` makes from a designed message.

### Or through an incoming webhook

Slack's other way in: an address the Slack app made for **one channel**
(Incoming Webhooks → Webhook URL). No token, no channel to pick, no channel
list, and Slack answers only "ok" — no message id comes back.

```js
const hook = slack.webhook({ url: 'https://hooks.slack.com/services/T…/B…/…' })
await hook.post({ text: 'Order 42 delivered', blocks }, { signal })   // → { channel: null, ts: null }
```

- **Only Slack's own address is taken** (`https://hooks.slack.com/services/…`):
  anything else is refused before a request is made, so a saved webhook can
  never make the server post to an address someone typed. Redirects are refused.
- The same waits and retries as the bot; a refusal (`no_service`,
  `channel_is_archived`, `action_prohibited`…) is a `SlackError` saying what
  to do (`SAY_WEBHOOK`).
- `origin` points it at a local server in tests; production never sets it.

## Logger client

Talks to the xeplr logs service over HTTP.

```js
var { configureLogger, createSession, log, closeSession, getSessionLogs } = require('@xeplr/utils')

configureLogger({ url: 'http://logs:19005' })       // else LOGS_URL, else http://localhost:19005
await createSession({ source: 'importer', action: 'nightly' })   // the service's JSON reply
await log(sessionId, 'info', 'Loaded 1200 rows', { table: 'orders' })
await closeSession(sessionId)
await getSessionLogs(sessionId)
```

`POST /internal/sessions`, `POST /internal/logs`, `POST /internal/sessions/:id/close`, `GET /internal/sessions/:id`. Each returns the service's JSON and **throws** on a non-2xx answer — catch it if logging must not break the work being logged.

## Isomorphic

`@xeplr/utils/isomorphic` runs in the browser (bundled) and in Node — no `fs`, no Node `crypto` except as a fallback where Web Crypto is missing.

```js
import { HTTP, STATUS, msg, readResponse, normalizeEmail } from '@xeplr/utils/isomorphic'
```

| export | |
|---|---|
| `HTTP` | `OK` 200, `CREATED` 201, `BAD_REQUEST` 400, `UNAUTHORIZED` 401, `FORBIDDEN` 403, `NOT_FOUND` 404, `CONFLICT` 409, `VALIDATION_ERROR` 422, `TOO_MANY_REQUESTS` 429, `SERVER_ERROR` 500, `SERVICE_UNAVAILABLE` 503 |
| `STATUS` | application codes: `SUCCESS`, `CREATED`, `UPDATED`, `DELETED`, the error names matching `HTTP`, and auth codes (`LOGIN_SUCCESS`, `LOGIN_FAILED`, `INVALID_TOKEN`, …) |
| `MESSAGES`, `msg(key, lang?)` | message strings in `en` and `fr`; `msg` falls back to `en`, then to the key |
| `configureLang(lang)`, `getLang()` | language: `configureLang`, else `APP_LANG`, else `window.__APP_LANG__`, else `en` |
| `readResponse(body)` | reads the [response shape](#responses): `{ code, message, error, dataArray, updatedIds, ok, hasError, hasData, hasUpdates, first, is(status) }` |
| `normalizeEmail(email)`, `isDotInsensitive(domain)` | lower-cases; for `gmail.com` and `googlemail.com` also removes dots and `+alias` from the local part, so `j.doe+x@gmail.com` and `jdoe@gmail.com` are one user |
| `encrypt`, `decrypt` | see below |
| `formatDbDateTime`, `mysqlDateTime`, `formatDate`, `formatDateTime`, `deepClone`, `isEmpty` | `formatDate` → `15 Mar 2026` (`en-GB` default) |
| `COUNTRIES`, `STATES`, `STATES_IN` | `[{ code, name }]` — ISO countries; states of India (`STATES.IN`) |

### Crypto

AES-256-GCM with a key derived from a passphrase (PBKDF2, SHA-256, 100 000 iterations), using Web Crypto.

```js
var { encrypt, decrypt } = require('@xeplr/utils/isomorphic/crypto')

var blob = await encrypt(JSON.stringify({ host, port, user, password }), process.env.ENCRYPTION_KEY)
var config = JSON.parse(await decrypt(blob, process.env.ENCRYPTION_KEY))
```

`encrypt` returns base64 of salt (16 bytes) + IV (12) + ciphertext; a fresh salt and IV each time, so the same text never encrypts the same way twice. This is the format of xeplr's **encrypted database connection strings**: `@xeplr/db` (`xeplr-db-encrypt`) writes them and decrypts them with `ENCRYPTION_KEY`, and `SqlQueue` decrypts string `connections` the same way. `decrypt` throws on a wrong key or a changed payload.

`encryptSplit(text, key, salt?)` → `{ salt, ciphertext }` and `decryptSplit(ciphertext, key, salt)` keep the salt out of the payload, for storing it separately. `encryptSplit` and `decryptSplit` are only on the `isomorphic/crypto` subpath.

## Tests

```sh
npm test
```

`node --test` over `test/*.test.js`:

- **cache** — `delPattern` against a local Redis (`REDIS_HOST`/`REDIS_PORT`, a per-run `REDIS_PREFIX`); skipped, and reported as skipped, when no Redis answers.
- **email** — `checkEmail` and a real send against fake SMTP servers started in the test (one that answers, one that never does); Brevo with `fetch` stubbed, AWS and Azure without contacting them.
- **file links** — `file-links.test.js`: a real HTTP server serving links whole, in parts and HEAD, 410 after the time or the group closing, from a second FileLinks over the same Redis (another worker); `download` resuming after the connection is dropped twice (asks only for the rest), a server ignoring Range, 410/403 ending at once, 5xx tried again, the size check, the stop.
- **SQL** — `classifySqlError` for each dialect, and `SqlQueue`'s retry, bisect, backpressure, abort and encrypted connections.

## License

MIT

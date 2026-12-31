# @xeplr/utils — map

Shared server-side building blocks for every xeplr backend: email (SMTP/Brevo/SES/Azure), Redis cache,
in-process queues incl. `SqlQueue` (the uploader's writer in @xeplr/actions), shared runs across processes,
rate limit/lockout, shared budget, uploads, file links (hand a file to another machine; resumable download), SMS/OTP/TOTP, Slack (post as a bot or through a webhook), logs client, SQL error classification, plus an
`isomorphic/` part (codes, messages, crypto) bundled into UIs. NOT a framework: no routes, no migrations (`FileLinks.handler()` is a handler the host mounts).

## Where things are
- `index.js` — root exports. `package.json` `exports` lists the only allowed subpaths (no `lib/sql-error`).
- `lib/email.js` — `configureEmail()`, `sendEmail(to, subject, html, cc, attachments, extra)` → `cleanExtra()` (`{ text, headers }`, `HEADERS_ALLOWED`) → `_sendDirect()` → `sendViaSMTP/AWS/Azure/Brevo()` (each sends the text part + headers; AWS goes raw when there are headers); `smtpFromEnv()`, `emailConfigFromEnv()` (every provider's settings — aws/azure too, or a configured send has none), `configureFromEnv()`, `checkEmail()` (aws/azure: also `missingLibraries()` over `PROVIDER_LIBRARIES`, the optional peers each provider loads); queue mode + `getDeadLetterQueue()`, `replayDeadLetters()`.
- `lib/cache.js` — `configureCache()`, `getClient()`, `get/set/del/delPattern()` (swallow errors), `disconnectCache()`; lazy `loadRedis()`.
- `lib/queue.js` — `Queue` (memory/redis list, `_scheduleNext()` timer) and `SqlQueue` (`addToQueue` backpressure, `abort(movementId)`, `stats()`, `drain()`, `_workerLoop/_processItem`, `defaultErrorExecutor()`: retry / bisect / error-table / drop / fatal).
- `lib/sql-error.js` — `classifySqlError()` (pg SQLSTATE class, mysql errno, mssql number, socket codes), `isRetryableSqlError()`.
- `lib/runStore.js` — `RunStore` (memory or Redis): `save/load`, `claim/release`, `requestStop/onStop` (pub/sub), `rememberFinal/recentFinals`, `getJson/setJson`; `RunStore.fromEnv()` (XEPLR_RUNS_STORE, refuses unset in a cluster worker).
- `lib/runRegistry.js` — `RunRegistry`: `start(work, { userId, kind, timeLimitMs, onChange })`, `view()`, `stop()`; `_say` (≤1/s), `_settle`, `_stopHere`.
- `lib/rateLimiter.js` — `RateLimiter`: `middleware()` (fails open), `lockedFor/fail/reset()` (lockout, fails closed).
- `lib/sharedBudget.js` — `SharedBudget.acquire(amount, { signal, onWait })` → lease; `redisStore()` (Lua, FIFO) / `memoryStore()`.
- `lib/fileUploader.js` — `FileUploader` (multer): `single/array/fields()`, `_authGuard`, `_folderStep` (destination asked per request), default `tenantUploads()` via `@xeplr/db/lib/dataDir`.
- `lib/fileLinks.js` — `FileLinks` (memory or Redis, `fromEnv()` = XEPLR_RUNS_STORE): `create(file, { seconds, group, name })` → token, `find`, `closeGroup`, `handler()` (the host mounts it as a public route; 410 expired); `FileLinks.sendFile(req, res, file)` (Range/HEAD), `FileLinks.download(url, dest, opts)` (resumes with Range, retries 5xx/network, size check, signal).
- `lib/response.js` — `respond(res, httpCode, statusCode, messageKey, options)`, `sanitizeError()`.
- `lib/hostGuard.js` — `isInternalHost(host)`, `internalReason(ip)` (SSRF guard for user-typed hosts).
- `lib/sms.js` (`register/setDefault/send/getProviders`, config-driven HTTP providers), `lib/otp.js` (`requestOtp/verifyOtp/cancelOtp`, Redis), `lib/totp.js` (`newSecret/codeAt/verify/otpauthUrl`).
- `lib/slack.js` — `create({ token, endpoint?, timeoutMs?, retries? })` → `post`, `channels`, `check`, `call`; 429 waited per Retry-After (≤30 s), 5xx/network retried 1-2-4 s; `SlackError` with Slack's `code` + `SAY` (what to do); `webhook({ url, origin? })` → `post` (an incoming webhook: only `https://hooks.slack.com/services/…`, `SAY_WEBHOOK`)
- `lib/logger.js` — logs-service HTTP client (`LOGS_URL`); `lib/helpers.js` — `generateId()`, `formatDbDateTime()`.
- `isomorphic/index.js` — `HTTP`, `STATUS`, `msg()`, `configureLang()`, `readResponse` (`responseReader.js`), `normalizeEmail` (`emailNormalizer.js`), helpers, countries/states.
- `isomorphic/crypto.js` — `encrypt/decrypt` (AES-256-GCM, PBKDF2), `encryptSplit/decryptSplit`: the format of every encrypted DB connection string.

## Flow
- Email: `configureEmail({ provider, useQueue })` → `sendEmail()` → queue (`Queue`, retries, dead letter) or `_sendDirect()` → provider function.
- Data movement write: actions uploader → `new SqlQueue({ executor, connections, encryptionKey })` → `addToQueue({ movementId, meta: { rows } })` → `_processItem` → on error `classifySqlError` → `defaultErrorExecutor` → bisect / `onErrorTable` / retry after `retryDelaysMs`.
- Shared run: `RunRegistry.start()` → work(onProgress, signal) in this process → `_say` → `RunStore.save()`; another process `view()` → `load()`; `stop()` → `requestStop()` → owner's `onStop` → `_stopHere` aborts the signal.

## To change X, edit Y
- New email provider → `lib/email.js` (`sendVia*` reading `providerSettings()`, `_sendDirect`, `emailConfigFromEnv` — it must build the provider's settings, `checkEmail`, its library in `PROVIDER_LIBRARIES` + an optional peer in package.json) + README Email.
- Which SQL errors retry vs not → `lib/sql-error.js` tables; what SqlQueue does with them → `queue.js defaultErrorExecutor()`.
- SqlQueue memory/backpressure/abort → `SqlQueue.addToQueue()`, `_releaseBackpressure()`, `abort()`, `_purgeAborted()`.
- Run record shape / keep times → `runRegistry.js viewOf()`, `runStore.js` (`KEEP_SECONDS`, `RUNNING_SECONDS`, `MAX_SHARED_BYTES`).
- Cache key prefixing → `cache.js configureCache()/getClient()` (Queue, RateLimiter, otp, RunStore all go through it).
- Upload folder rules → `fileUploader.js _folderStep()`, `tenantUploads()`.
- Internal-address ranges → `hostGuard.js internalReason()`.
- Status codes / messages for UIs → `isomorphic/codes.js`, `isomorphic/messages.js`.
- A new subpath → `package.json` `exports` + README "What you can require".

## Rules and traps
- Optional peers (`ioredis`, `nodemailer`, `multer`, `@xeplr/db`, aws/azure SDKs) load on first use; never require them at module top.
- Every app sets its own `REDIS_PREFIX` (default `xeplr:` collides across apps; `@xeplr/auth` refuses it).
- Cache never throws (returns null); RateLimiter middleware fails open; lockout (`fail/lockedFor`) fails closed — keep each that way.
- `RunStore` in Redis mode without a client is a silent no-op; with several processes `XEPLR_RUNS_STORE=redis` is required.
- Runs are visible/stoppable only by their `userId` (string-compared).
- `FileUploader` must resolve `destination` while the request is handled (AsyncLocalStorage tenant), not when multer reads bytes.
- Isomorphic code: no `fs`, no Node-only APIs (Web Crypto first) — it ships to browsers.
- Timers `.unref()` (Queue, RateLimiter, RunRegistry, SharedBudget do; SqlQueue's retry `setTimeout` in `_processItem` does not).
- Lib code here mixes `const` and `var`; new backend code uses `var`.

## Test
- `npm test` = `node --test test/*.test.js`.
- Redis (`REDIS_HOST`/`REDIS_PORT`, local 127.0.0.1:6379) for `cache-delPattern`, `run-registry` (spawns `test/fixtures/runProcess.js` as a second process), `shared-budget`, `otp-delivery`, `totp-lockout`; each sets a per-pid `REDIS_PREFIX`.
- `sql-error.test.js` live parts read `PGHOST PGPORT PGUSER PGPASSWORD PGDATABASE` (fallback localhost:5435, postgres/postgres) and `MYSQL_*`; skipped when unreachable or `pg`/`mysql2` not resolvable (`pg` is not a devDependency here). Local: `PGHOST=localhost PGPORT=5432 PGUSER=vikasbhandari npm test` — an empty `PGPASSWORD` falls back to `postgres`.
- `file-links` (real HTTP + Redis; download resume over dropped connections).
- `slack` (a real local HTTP server answering as Slack's Web API), `email-check` (fake SMTP servers in-test), `sql-queue`, `host-guard` (real DNS), `fileUploader-destination` (own temp `XEPLR_DATA_DIR`), `exports`.

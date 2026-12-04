import { createClient } from '@supabase/supabase-js'

const SUPABASE_URL  = process.env.REACT_APP_SUPABASE_URL
const SUPABASE_ANON = process.env.REACT_APP_SUPABASE_ANON_KEY

// FabHub auth: the login flow mints a short-lived JWT (via the mint-session Edge
// Function) that carries the user's role; RLS policies (migration 024) read it.
// We feed that token to supabase-js via the `accessToken` option so every REST
// and realtime call is made as the logged-in user. When logged out we fall back
// to the anon key, which RLS denies — so no data is reachable without a login.
let _appToken = null
export const setAppToken = (t) => { _appToken = t || null }
export const getAppToken = () => _appToken
// Who the current role token belongs to (the JWT carries `username`). Used to
// tag queued writes so one person's held changes are never replayed under
// someone else's login on a shared PC (history tables record the JWT username).
const _usernameOf = (tok) => {
  try {
    const part = (tok || '').split('.')[1]
    if (!part) return ''
    const json = atob(part.replace(/-/g, '+').replace(/_/g, '/'))
    return JSON.parse(json).username || ''
  } catch (e) { return '' }
}
const _tokenUsername = () => _usernameOf(_appToken)
// True once the role token's lifetime (expires_in at login, default 12h) has
// passed. Nothing re-checked this after boot, so a tab left open past it kept
// sending an expired token and every save was rejected.
export const appTokenExpired = () => {
  if (!_appToken) return false
  try { const exp = Number(localStorage.getItem('gmd:token_exp') || 0); return !!exp && exp <= Date.now() } catch (e) { return false }
}
// Fired when the server (or the local clock) says the login has expired, so
// the UI can ask the user to log in again. Writes made meanwhile are held in
// the queue, not dropped.
let _onSessionExpired = null
export const setSessionExpiredHandler = (fn) => { _onSessionExpired = fn }
const _showExpired = () => { try { _onSessionExpired && _onSessionExpired() } catch (_) {} }
// ── Idle logout (Paulo, 2026-11-15): anyone who used FabHub in the last 4 hours
// stays logged in (the token is renewed in the background); 4 hours with no
// click, key, touch or scroll logs them out. Activity is shared across tabs
// through localStorage. Saves waiting in the queue stay there and go out after
// the next login (the queue is kept per user).
export const IDLE_LIMIT_MS = 4 * 60 * 60 * 1000
const _ACTIVE_KEY = 'gmd:last_active'
let _lastActiveWrite = 0
const _markActive = (force) => {
  const now = Date.now()
  if (!force && now - _lastActiveWrite < 60 * 1000) return false // at most once a minute
  _lastActiveWrite = now
  try { localStorage.setItem(_ACTIVE_KEY, String(now)) } catch (e) { /* storage disabled */ }
  return true
}
// True when this browser has seen no activity for IDLE_LIMIT_MS. No record yet
// (a token from before this rule) counts as active once: the record starts now.
export const idleTooLong = () => {
  let last = 0
  try { last = Number(localStorage.getItem(_ACTIVE_KEY) || 0) } catch (e) { return false }
  if (!last) { _markActive(true); return false }
  return Date.now() - last > IDLE_LIMIT_MS
}
let _onIdleLogout = null
export const setIdleLogoutHandler = (fn) => { _onIdleLogout = fn }
const _idleLogout = () => {
  if (!_appToken) return
  appLogout()
  try { _onIdleLogout && _onIdleLogout() } catch (_) {}
}
const _notifyExpired = () => {
  if (idleTooLong()) { _idleLogout(); return }
  // A token renewed less than a minute ago is still being refused: renewing
  // again won't help (e.g. the server's JWT secret changed) and would loop
  // renew → flush → refused → renew. Ask the user to log in instead.
  if (_lastRenewAt && Date.now() - _lastRenewAt < 60 * 1000) { _showExpired(); return }
  // Try a silent renewal first; only ask the user to log in if that fails.
  // refreshAppToken() de-duplicates, so a burst of failing writes costs one call.
  refreshAppToken().then(ok => {
    if (ok) { sbFlushQueue(true) }
    else _showExpired()
  })
}
export const hasAppToken = () => !!_appToken
// No role token = signed out (login screen, or a session that expired while the
// tab was closed). Any write sent now goes out as `anon`, which RLS always
// rejects — and that used to raise the red "server rejected a change … NOT
// saved" toasts on the login screen (seen live 2026-09-29: the boot load ran
// signed-out, got empty lists back, and re-pushed every cached standalone BOQ as
// "local-only"). Don't send it at all; nothing a signed-out user does is a save.
const _signedOut = (op, table) => {
  if (_appToken) return false
  console.warn(`SB ${op} ${table}: skipped — not signed in`)
  return true
}

export const supabase = (SUPABASE_URL && SUPABASE_ANON)
  ? createClient(SUPABASE_URL, SUPABASE_ANON, {
      auth: { persistSession: false, autoRefreshToken: false },
      accessToken: async () => _appToken || SUPABASE_ANON,
    })
  : null

export const isSupabaseReady = () => !!supabase

// Verify credentials server-side and obtain the role-bearing token.
// Returns { user } on success or { error } on bad credentials; throws on network
// failure (so callers can fall back to offline/local login).
export const appLogin = async (username, password) => {
  const res = await fetch(`${SUPABASE_URL}/functions/v1/mint-session`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: SUPABASE_ANON, Authorization: `Bearer ${SUPABASE_ANON}` },
    body: JSON.stringify({ username, password }),
  })
  let data = {}
  try { data = await res.json() } catch (e) { /* non-JSON */ }
  if (!res.ok) return { error: data.error || `Login failed (${res.status})` }
  _markActive(true) // logging in is activity
  _storeToken(data)
  return { user: data.user }
}

const _storeToken = (data) => {
  _appToken = data.access_token
  try {
    localStorage.setItem('gmd:token', data.access_token)
    localStorage.setItem('gmd:token_exp', String(Date.now() + (data.expires_in || 43200) * 1000))
  } catch (e) { /* storage disabled */ }
}

// Silent renewal: trade the current, still-valid token for a fresh 4h one
// (on activity once the token is 15 minutes old, or in its last hour).
// mint-session re-checks the account each time, never renews an expired token,
// and refuses after 7 days from the last password login. Resolves true on success. Concurrent
// callers share one request. Never throws; on any failure the caller falls back
// to the "log in again" path from before.
let _refreshing = null
let _refusedToken = null // the server said no for this token — don't keep asking every minute
let _lastRenewAt = 0
// Told after each successful renewal, with the account as the server re-read it
// (so the UI can pick up a role change and clear the "log in again" banner).
let _onTokenRenewed = null
export const setTokenRenewedHandler = (fn) => { _onTokenRenewed = fn }
export const refreshAppToken = () => {
  if (!_appToken || !SUPABASE_URL || _appToken === _refusedToken) return Promise.resolve(false)
  // Idle for 4h: never renew; log out instead.
  if (idleTooLong()) { _idleLogout(); return Promise.resolve(false) }
  if (_refreshing) return _refreshing
  const sent = _appToken
  _refreshing = (async () => {
    // Boot waits on this, so a hung request must not hold the app on a blank
    // screen: give up after 10s and fall back to the login screen / banner.
    const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null
    const timer = ctl ? setTimeout(() => ctl.abort(), 10000) : null
    try {
      const res = await fetch(`${SUPABASE_URL}/functions/v1/mint-session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: SUPABASE_ANON, Authorization: `Bearer ${SUPABASE_ANON}` },
        body: JSON.stringify({ refresh_token: sent }),
        signal: ctl ? ctl.signal : undefined,
      })
      // 401/403: expired too long, past the 7-day cap, inactive, or not ours.
      // 400: a mint-session that predates renewal ("Missing credentials").
      // None of these change by asking again with the same token.
      if (res.status === 400 || res.status === 401 || res.status === 403) { _refusedToken = sent; return false }
      if (!res.ok) return false // 5xx / gateway: transient, may retry later
      const data = await res.json()
      if (!data || !data.access_token) return false
      // Logged out (or another user logged in) while the request was in flight:
      // don't resurrect the old session.
      if (_appToken !== sent) return false
      // Never adopt a token for a different person than the one we sent.
      if (_usernameOf(data.access_token) !== _usernameOf(sent)) return false
      _storeToken(data)
      _lastRenewAt = Date.now()
      try { _onTokenRenewed && _onTokenRenewed(data.user || null) } catch (_) {}
      return true
    } catch (e) { return false } finally { if (timer) clearTimeout(timer); _refreshing = null }
  })()
  return _refreshing
}
// ms until the current token expires (negative once expired; null if none).
const _msLeft = () => {
  try { const exp = Number(localStorage.getItem('gmd:token_exp') || 0); return exp ? exp - Date.now() : null } catch (e) { return null }
}
// Tokens last 4h (mint-session). Activity renews a token once it is 15 minutes
// old (ACTIVE_RENEW_LEFT_MS), so a token always ends about 4h after the user's
// last click: a phone in a pocket or a sleeping laptop keeps its login for the
// full 4 hours, and the server, not only this browser, enforces the cut-off.
// The 5-minute timer below is a backstop for the token's last hour.
const RENEW_BEFORE_MS = 60 * 60 * 1000
const ACTIVE_RENEW_LEFT_MS = (4 * 60 - 15) * 60 * 1000
const _maybeRenew = () => {
  if (!_appToken) return
  if (idleTooLong()) { _idleLogout(); return }
  const left = _msLeft(); if (left != null && left < RENEW_BEFORE_MS) refreshAppToken()
}
if (typeof window !== 'undefined') {
  // What counts as using FabHub. Opening or focusing the tab alone does not.
  ;['pointerdown', 'keydown', 'touchstart', 'wheel'].forEach(ev =>
    window.addEventListener(ev, () => {
      if (!_markActive(false) || !_appToken) return
      const left = _msLeft()
      if (left != null && left < ACTIVE_RENEW_LEFT_MS) refreshAppToken()
    }, { passive: true, capture: true }))
  // Every 5 min while open, plus on wake/focus (timers don't run while a laptop sleeps).
  setInterval(_maybeRenew, 5 * 60 * 1000)
  window.addEventListener('focus', _maybeRenew)
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') _maybeRenew() })
  // Another tab renewed: adopt its token so this tab doesn't renew separately.
  // Only for the SAME user — on a shared PC a different person logging in on
  // another tab must never turn this tab's saves into theirs. Removals
  // (logout elsewhere) are ignored, as before: silently signing this tab out
  // would make its saves quietly skip.
  window.addEventListener('storage', (e) => {
    if (e.key !== 'gmd:token' || !e.newValue || !_appToken) return
    if (_usernameOf(e.newValue) === _tokenUsername()) _appToken = e.newValue
  })
}

// Boot: restore the token, or log out if this browser has been idle for 4h.
// An expired token is only tried once (the server refuses it since 2026-11-15)
// and the user lands on the login screen.
export const restoreOrRefreshAppToken = async () => {
  // Reopened after 4h or more without activity: back to the login screen.
  if (idleTooLong()) { appLogout(); return false }
  if (restoreAppToken()) return true
  let t = null
  try { t = localStorage.getItem('gmd:token') } catch (e) { /* storage disabled */ }
  if (!t) return false
  _appToken = t
  if (await refreshAppToken()) return true
  _appToken = null
  return false
}

// Restore a still-valid token on boot; returns true if a usable token was loaded.
export const restoreAppToken = () => {
  try {
    const t = localStorage.getItem('gmd:token')
    const exp = Number(localStorage.getItem('gmd:token_exp') || 0)
    if (t && exp > Date.now()) { _appToken = t; return true }
  } catch (e) { /* storage disabled */ }
  _appToken = null
  return false
}

export const appLogout = () => {
  _appToken = null
  try { localStorage.removeItem('gmd:token'); localStorage.removeItem('gmd:token_exp'); localStorage.removeItem(_ACTIVE_KEY) } catch (e) { /* noop */ }
}

// App-wide write-failure hook: register a callback to be told when ANY write
// (insert/update/upsert/delete) fails, so the UI can warn the user that changes
// aren't reaching the server (instead of failing silently in 160+ call sites).
let _onWriteError = null
export const setSbErrorHandler = (fn) => { _onWriteError = fn }
// Fired only when a queued write is given up on for good (non-retryable, or
// 8 retries exhausted) — distinct from _onWriteError, which fires on every
// transient failure and is throttled. A permanent drop must never be
// throttled or silent: it's the one path left where a change the user
// believes saved will NEVER reach the server on its own.
let _onWriteDropped = null
export const setSbDropHandler = (fn) => { _onWriteDropped = fn }
// Classify a write failure so the UI can show an accurate message instead of
// always blaming "you may be offline" — a stale/expired session, a permission
// error, or a schema mismatch (all common right after a domain/project
// migration) are not offline issues and won't fix themselves on reconnect.
const _classifyError = (msg, code) => {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return 'offline'
  // A FabHub rule refused the change: a trigger's RAISE (P0001) or a check
  // (23514, also what the guards raise with errcode = 'check_violation'). These
  // messages are written for people ("CE-2026-1431 is a mother PO and can't
  // carry a BOQ"), and contain none of the words matched below, so they used to
  // fall through to 'server': retried 8 times behind a "you may be offline"
  // toast while the real reason was never shown (Jessica / Jena, 2026-11-13).
  if (code === 'P0001' || code === '23514') return 'rule'
  if (code === '42501') return 'auth'
  const m = (msg || '').toLowerCase()
  // An expired login is NOT a permission problem: the same write succeeds as
  // soon as the user logs in again. It used to fall into 'auth' (via 'jwt'),
  // which is never retried — so every save after the 12h token lifetime was
  // thrown away while the screen still showed it.
  if (m.includes('jwt expired') || m.includes('pgrst303') || m.includes('pgrst301')) return 'expired'
  if (m.includes('failed to fetch') || m.includes('load failed') || m.includes('network')) return 'network'
  if (m.includes('permission denied') || m.includes('row-level security') || m.includes('jwt') || m.includes('not authorized')) return 'auth'
  // PostgREST PGRST204 ("Could not find the 'x' column of 'y' in the schema
  // cache") is a schema mismatch — replaying the identical payload can never
  // succeed, so it must be non-retryable ('data'), not the retryable 'server'
  // it used to fall through to. Left as 'server' it re-fired "Still can't sync"
  // every heartbeat for 8 cycles before dropping the whole write. Seen live:
  // an older cached client queued a PO carrying the pre-rename 'po_disc_type'
  // column, which this schema no longer has.
  // FabHub's own refusals (AP duplicate guard) can never succeed by replaying.
  if (m.includes('duplicate_block') || m.includes('duplicate_review')) return 'data'
  if (m.includes('does not exist') || m.includes('violates') || m.includes('invalid input syntax') || m.includes('duplicate key') || m.includes('schema cache') || m.includes('could not find')) return 'data'
  return 'server'
}
// Non-retryable failures will never succeed by replaying the same op — retrying
// them just wedges the queue (blocking every write queued behind them) and
// re-fires the "offline" toast forever even though the connection is fine.
const _isDuplicate = (error) => (error && (error.code === '23505' || /duplicate key/i.test(error.message || '')))
const _isRetryable = (kind) => kind !== 'auth' && kind !== 'data' && kind !== 'rule' && kind !== 'gone'
const _writeFailed = (op, table, msg, code) => {
  const kind = _classifyError(msg, code)
  if (kind === 'expired') _notifyExpired()
  try { _onWriteError && _onWriteError(op, table, msg, kind) } catch (_) {}
  return kind
}
// A non-retryable failure on a LIVE (first-attempt) write is never enqueued, so
// it never reaches the queue's drop path — it used to fire only the throttled,
// generic _onWriteError toast and then vanish. That left the true cause silent:
// e.g. a new deal whose insert is rejected for bad data never lands, and the
// user only ever sees the downstream mystery ("No row matched id=… — it may not
// exist on the server yet") when a later edit to that ghost row is dropped.
// Surface it through the same drop hook a queue give-up uses, so the ACTUAL
// failing write and its reason are shown, not just its orphaned side effects.
const _notifyDropped = (op, kind, msg) => { try { _onWriteDropped && _onWriteDropped(op, kind, msg) } catch (_) {} }

// ── OFFLINE WRITE QUEUE ──────────────────────────────────────────────────────
// When a write fails (offline, transient network, RLS hiccup) the operation is
// persisted to localStorage and replayed automatically on reconnect / focus /
// interval, so changes that didn't reach the server are recovered instead of
// just warned about. A badge in the UI shows how many writes are still pending.
const QKEY = 'fabhub_sync_queue'
let _queue = []
try { _queue = JSON.parse(localStorage.getItem(QKEY) || '[]') } catch (_) { _queue = [] }
let _queueListeners = []
let _seq = 0
const _saveQueue = () => {
  try { localStorage.setItem(QKEY, JSON.stringify(_queue)) } catch (_) {}
  _queueListeners.forEach(fn => { try { fn(_queue.length) } catch (_) {} })
}
export const sbQueueSize = () => _queue.length
// Ids that have a write still waiting in the offline queue — i.e. rows that may
// legitimately exist locally but not yet on the server (a create still in
// flight, or an edit to a row the server hasn't got yet). mergeLocalOnly uses
// this to keep exactly those on a reload while dropping local-only rows the
// server has actually deleted, instead of resurrecting every deleted record.
// Only inserts/upserts/updates count; a pending delete means we WANT it gone.
export const sbPendingIds = () => {
  const ids = new Set()
  for (const op of _queue) {
    if (op.kind === 'insert' || op.kind === 'upsert' || op.kind === 'insertIfMissing') { if (op.data && op.data.id != null) ids.add(op.data.id) }
    else if (op.kind === 'update') { if (op.id != null) ids.add(op.id) }
  }
  return ids
}
export const sbOnQueueChange = (fn) => { _queueListeners.push(fn); return () => { _queueListeners = _queueListeners.filter(f => f !== fn) } }
const _enqueue = (op) => { _queue.push({ qid: `${Date.now()}_${_seq++}`, attempts: 0, owner: _tokenUsername(), ...op }); _saveQueue() }

// A hung request (no error, no success — seen on some flaky/restrictive
// networks) must not block forever: without a timeout it holds the single
// in-flight flush lock open indefinitely, so every later retry — automatic
// AND manual — silently no-ops with no explanation ("Unknown error"). Racing
// against a timeout guarantees _replay always resolves so the lock releases.
const _REPLAY_TIMEOUT_MS = 12000
const _withTimeout = (promise) => Promise.race([
  promise,
  new Promise(resolve => setTimeout(() => resolve({ error: { message: 'Request timed out — the server did not respond in time.' } }), _REPLAY_TIMEOUT_MS)),
])
const _sleep = (ms) => new Promise(r => setTimeout(r, ms))

// Tables whose most recent read failed after all retries. sbLoadAll snapshots
// this so the caller can tell "the server genuinely returned no rows" apart from
// "we never got a usable answer" — the latter must NOT be treated as an empty
// table (which would look like the data was deleted) and should be surfaced.
const _readFailures = new Set()
export const consumeReadFailures = () => { const s = [..._readFailures]; _readFailures.clear(); return s }
// PostgREST PGRST204 names the offending column: "Could not find the 'x'
// column of 'y' in the schema cache". Capture it so a payload written by an
// older client can be self-healed by dropping just that field.
const _MISSING_COL_RE = /could not find the '([^']+)' column/i
// Run the op's actual write once and return its { error }.
const _runOp = async (op) => {
  if (op.kind === 'insertIfMissing') {
    // Plain INSERT, no RETURNING, no ON CONFLICT: the only form a role with
    // INSERT-but-not-UPDATE/SELECT rights (e.g. Sales on project_budgets) can
    // run. A duplicate means an earlier attempt (or someone else) already
    // created the row — that is success, not an error.
    const res = await _withTimeout(supabase.from(op.table).insert(op.data))
    if (res.error && _isDuplicate(res.error)) return { error: null }
    return res
  }
  if (op.kind === 'insert' || op.kind === 'upsert') {
    // Replay inserts as upserts when an id is present so a lost-response retry
    // can't create a duplicate; fall back to insert only when there's no id.
    if (op.data && op.data.id != null) return await _withTimeout(supabase.from(op.table).upsert(op.data, { onConflict: op.conflictCol || 'id' }))
    return await _withTimeout(supabase.from(op.table).insert(op.data))
  } else if (op.kind === 'update') {
    // .select('id') so a 0-row match (e.g. the target still doesn't exist on
    // the server — a parent write is itself still queued) isn't reported as
    // success. Without this the op gets shifted out of the queue as "done"
    // while nothing actually happened, and no one is ever told.
    const res = await _withTimeout(supabase.from(op.table).update({ ...op.data, updated_at: new Date().toISOString() }).eq('id', op.id).select('id'))
    if (!res.error && (!res.data || res.data.length === 0)) return { error: { code: 'FH_NO_ROW', message: `No row matched id=${op.id} — it may not exist on the server yet.` } }
    return res
  } else if (op.kind === 'delete') {
    return await _withTimeout(supabase.from(op.table).delete().eq('id', op.id))
  } else if (op.kind === 'deleteWhere') {
    let q = supabase.from(op.table).delete()
    if (op.op === 'in') q = q.in(op.column, op.value)
    else q = q.eq(op.column, op.value)
    return await _withTimeout(q)
  }
  return { error: null }
}
const _replay = async (op) => {
  try {
    const stripped = []
    // Bounded loop: a stuck payload from an older client can reference more
    // than one column this schema no longer has. Each PGRST204 tells us exactly
    // which one — drop it and retry so the rest of the row still lands instead
    // of the whole write being dropped and the change lost. The cap guards
    // against ever looping on an error we can't act on.
    for (let guard = 0; guard < 16; guard++) {
      const { error } = await _runOp(op)
      if (!error) {
        if (stripped.length) console.warn(`sync replay ${op.kind} ${op.table}: succeeded after dropping unknown column(s) not in the server schema: ${stripped.join(', ')}`)
        return { ok: true }
      }
      const miss = _MISSING_COL_RE.exec(error.message || '')
      const col = miss && miss[1]
      if (col && op.data && Object.prototype.hasOwnProperty.call(op.data, col)) {
        // The DB has no such column, so this field's value has nowhere to go —
        // strip it and persist the cleaned payload so the queue stops replaying
        // the obsolete shape even across reloads.
        delete op.data[col]
        stripped.push(col)
        _saveQueue()
        continue
      }
      console.warn(`sync replay ${op.kind} ${op.table}:`, error.message)
      // An update that matched no row. The queue replays in order, so a create
      // of this row queued before it has already landed or been dropped. Give
      // it one retry for a create still in flight (this tab, another tab or
      // another device); after that, retrying can never succeed: the row was
      // deleted on the server or this login can't see it. Until 2026-11-25 this
      // stayed 'server', and an edit to billing milestone INV-1726 (deleted
      // 2026-09-26) still showed "Still can't sync" on a phone two months later,
      // with a toast telling the user to "Push All Data to Cloud", which would
      // have put the deleted invoice back.
      if (error.code === 'FH_NO_ROW') {
        const createQueued = _queue.some(o => o !== op && o.table === op.table && (o.kind === 'insert' || o.kind === 'upsert' || o.kind === 'insertIfMissing') && o.data && o.data.id === op.id)
        const gone = !createQueued && (op.attempts || 0) >= 1
        return { ok: false, kind: gone ? 'gone' : 'server', message: gone ? `This record is no longer on the server (deleted, or not visible to your login), so the change to it was discarded. id=${op.id}` : error.message }
      }
      return { ok: false, kind: _classifyError(error.message, error.code), message: error.message }
    }
    return { ok: false, kind: 'data', message: 'Write dropped: too many unknown columns for the current schema.' }
  } catch (e) { console.warn(`sync replay threw ${op.kind} ${op.table}:`, e.message); return { ok: false, kind: _classifyError(e.message), message: e.message } }
}

let _flushing = false
// force=true (user tapped "retry now", or the periodic heartbeat) skips the
// navigator.onLine check — that flag is unreliable on some networks/browsers
// (VPNs, captive portals, mobile Safari) and can report false while the
// connection is actually fine, which silently blocked every retry forever
// even though nothing was actually wrong.
// Returns { synced, remaining, lastError } so a caller (e.g. the retry badge)
// can tell the user WHY it's still stuck instead of a generic "can't reach
// the server" — the classified kind plus the raw message from Supabase.
export const sbFlushQueue = async (force = false) => {
  if (!supabase) return { synced: 0, remaining: _queue.length, lastError: { kind: 'no-client', message: 'Supabase is not configured on this device.' } }
  if (_flushing) return { synced: 0, remaining: _queue.length, lastError: { kind: 'busy', message: 'A sync attempt is already in progress.' } }
  if (!_queue.length) return { synced: 0, remaining: 0, lastError: null }
  // Signed out: replaying now would fail as anon and drop the op for good. Hold
  // the queue until a login mints a token.
  if (!_appToken) return { synced: 0, remaining: _queue.length, lastError: { kind: 'auth', message: 'Not signed in.' } }
  if (!force && typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { synced: 0, remaining: _queue.length, lastError: { kind: 'offline', message: 'This device is offline.' } }
  }
  // Expired login: replaying now fails every op. Hold them until a fresh login.
  // A silent renewal is tried first; it just failed, so go straight to the banner.
  if (appTokenExpired() && !(await refreshAppToken())) { _showExpired(); return { synced: 0, remaining: _queue.length, lastError: { kind: 'expired', message: 'Your login expired — log in again to send held changes.' } } }
  _flushing = true
  let synced = 0, lastError = null
  // Replay only this login's ops (plus untagged ones from older clients).
  // Another person's held changes stay queued until THEY log in again.
  const me = _tokenUsername()
  const mine = (op) => !op.owner || !me || op.owner === me
  const _removeOp = (op) => { const i = _queue.indexOf(op); if (i >= 0) _queue.splice(i, 1) }
  try {
    for (;;) {
      const op = _queue.find(mine)
      if (!op) break
      const { ok, kind, message } = await _replay(op)
      if (ok) { _removeOp(op); _saveQueue(); synced++ }
      else if (kind === 'expired') {
        // Not the op's fault — keep it (attempts untouched) and stop.
        lastError = { kind, message, table: op.table }
        _notifyExpired()
        break
      }
      else if (!_isRetryable(kind)) {
        // Permission/schema/constraint errors will never succeed by replaying
        // the same payload — drop immediately instead of wedging every write
        // queued behind it for up to 8 retry cycles.
        console.error(`sync queue: dropping non-retryable op (${kind}) — ${op.kind} ${op.table}`)
        lastError = { kind, message, table: op.table }
        _removeOp(op); _saveQueue()
        try { _onWriteDropped && _onWriteDropped(op, kind, message) } catch (_) {}
      } else {
        op.attempts = (op.attempts || 0) + 1
        lastError = { kind, message, table: op.table }
        if (op.attempts >= 8) {
          console.error(`sync queue: dropping op after 8 tries — ${op.kind} ${op.table}`)
          _removeOp(op)
          try { _onWriteDropped && _onWriteDropped(op, kind, message) } catch (_) {}
        }
        _saveQueue()
        if (op.attempts < 8) break // preserve order; retry whole queue later
      }
    }
  } finally { _flushing = false }
  if (!lastError && _queue.length && !_queue.some(mine)) {
    const who = [...new Set(_queue.map(op => op.owner).filter(Boolean))].join(', ')
    lastError = { kind: 'other-user', message: `These changes were made by ${who || 'another user'} and will be sent when they log in on this device.` }
  }
  return { synced, remaining: _queue.length, lastError }
}

// Auto-flush on reconnect and on a slow heartbeat while anything is pending.
// The heartbeat forces through the same unreliable-onLine gap noted above — a
// stuck "online: false" reading should not mean a queued write waits forever.
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => { sbFlushQueue() })
  setInterval(() => { if (_queue.length) sbFlushQueue(true) }, 45000)
}

// Every one of these was a bare `await supabase.from(...)` with no timeout —
// only the offline-queue's _replay (above) raced against _withTimeout. A live,
// first-attempt call that hangs (no error, no success — the same flaky-network
// failure mode _replay was built to survive) left callers like saveDeal
// permanently suspended: the "Add Deal" button shows "Saving…" forever, the
// modal never closes, and if the user gives up and refreshes, sbLoadAll's
// fresh fetch (which never saw the write) replaces local state — data that
// only ever existed in memory is gone. Reported live 2026-07-03: Sales team
// stuck on "Saving…", deal lost on refresh. Wrapping every live call in the
// same _withTimeout race used for replay closes that hole.
export const sbInsert = async (table, data) => {
  if (!supabase || _signedOut('INSERT', table)) return null
  const { data: result, error } = await _withTimeout(supabase.from(table).insert(data).select().single())
  if (error) { console.error(`SB INSERT ${table}:`, error.message); const kind=_writeFailed('insert', table, error.message, error.code); if(_isRetryable(kind)) _enqueue({ kind: 'insert', table, data }); else _notifyDropped({ kind: 'insert', table, data }, kind, error.message) }
  return result
}

export const sbUpdate = async (table, id, data) => {
  if (!supabase || _signedOut('UPDATE', table)) return false
  // Every update stamps updated_at — but a few older tables never had that
  // column, and injecting it made PostgREST return PGRST204 ("Could not find
  // the 'updated_at' column of 'x' in the schema cache"). That classifies as a
  // non-retryable 'data' error, so the whole update was dropped and the user
  // got a scary "server rejected a change (bad data)" toast on an edit that was
  // otherwise fine (e.g. the turnover-date sync when editing an awarded deal).
  // Self-heal the same way _replay does for the offline queue: if a column in
  // the payload doesn't exist on the server, strip just that column and retry
  // so the rest of the row still lands. Bounded so it can never loop forever.
  // .select('id') so we can tell "updated 0 rows" apart from "updated 1 row" —
  // without it, Postgres reports success for an UPDATE that matched nothing
  // (e.g. the target row hasn't finished its own insert yet, on another device
  // or an unawaited parent write), and the change silently goes nowhere: no
  // error, so nothing queues it for retry, and no one is ever told.
  const payload = { ...data, updated_at: new Date().toISOString() }
  const stripped = []
  for (let guard = 0; guard < 16; guard++) {
    const { data: rows, error } = await _withTimeout(supabase.from(table).update(payload).eq('id', id).select('id'))
    if (error) {
      const miss = _MISSING_COL_RE.exec(error.message || '')
      const col = miss && miss[1]
      if (col && Object.prototype.hasOwnProperty.call(payload, col)) {
        delete payload[col]
        stripped.push(col)
        continue
      }
      console.error(`SB UPDATE ${table}:`, error.message); const kind=_writeFailed('update', table, error.message, error.code); if(_isRetryable(kind)) _enqueue({ kind: 'update', table, id, data }); else _notifyDropped({ kind: 'update', table, id, data }, kind, error.message); return false
    }
    if (stripped.length) console.warn(`SB UPDATE ${table}: succeeded after dropping column(s) not in the server schema: ${stripped.join(', ')}`)
    if (!rows || rows.length === 0) {
      console.warn(`SB UPDATE ${table}: no row matched id=${id} (not created yet on the server?) — queuing for retry`)
      _enqueue({ kind: 'update', table, id, data })
      return false
    }
    return true
  }
  console.error(`SB UPDATE ${table}: too many unknown columns for the current schema — giving up`)
  _writeFailed('update', table, 'Write dropped: too many unknown columns for the current schema.')
  return false
}

// Returns true/false so a caller that's about to write a DEPENDENT row (e.g. a
// child referencing this row's id via a foreign key) can wait for and confirm
// success first — otherwise the child write can reach the server before the
// parent commits and fail an FK check, which sync retry can never fix (a "data"
// error like a constraint violation is never retried, only dropped).
// ignoreDuplicates:true → INSERT ... ON CONFLICT DO NOTHING. Use it for
// "make sure this parent row exists" writes (FK-safety before a child insert)
// so they can NEVER overwrite an existing row with a stale local copy — a real
// cross-user clobber vector when this device's `deals` state lags the server.
export const sbUpsert = async (table, data, conflictCol = 'id', { ignoreDuplicates = false } = {}) => {
  if (!supabase || _signedOut('UPSERT', table)) return false
  const { error } = await _withTimeout(supabase.from(table).upsert(data, { onConflict: conflictCol, ignoreDuplicates }))
  if (error) { console.error(`SB UPSERT ${table}:`, error.message); const kind=_writeFailed('upsert', table, error.message, error.code); if(_isRetryable(kind)) _enqueue({ kind: 'upsert', table, data, conflictCol }); else _notifyDropped({ kind: 'upsert', table, data, conflictCol }, kind, error.message); return false }
  return true
}

// Like sbUpsert, but tells the caller why a write was refused. An AP duplicate
// refusal (DUPLICATE_BLOCK / DUPLICATE_REVIEW from the database) is returned to
// the caller, which explains it or asks a Manager for a reason; it is never
// queued or reported as a sync failure.
export const sbUpsertDetailed = async (table, data, conflictCol = 'id') => {
  if (!supabase || _signedOut('UPSERT', table)) return { ok: false, message: '' }
  const { error } = await _withTimeout(supabase.from(table).upsert(data, { onConflict: conflictCol }))
  if (!error) return { ok: true }
  const message = error.message || ''
  const code = error.code
  const dup = /DUPLICATE_(BLOCK|REVIEW)/.exec(message)
  if (dup) return { ok: false, message, duplicate: dup[1] === 'REVIEW' ? 'review' : 'block' }
  console.error(`SB UPSERT ${table}:`, message)
  const kind = _writeFailed('upsert', table, message, code)
  const queued = _isRetryable(kind)
  if (queued) _enqueue({ kind: 'upsert', table, data, conflictCol }); else _notifyDropped({ kind: 'upsert', table, data, conflictCol }, kind, message)
  return { ok: false, message, queued }
}

// Create a row only if it doesn't exist yet; never overwrite. Unlike sbUpsert
// this needs nothing but INSERT rights — Postgres RLS applies UPDATE (and
// SELECT) checks to ANY "ON CONFLICT" insert, even DO NOTHING, so upsert
// silently failed for roles that may create but not edit a row: Sales raising
// a CE request, or the 🏆 award writing a starting budget (verified against
// production as role Sales, 2026-10-06). A duplicate = already there = success.
export const sbInsertIfMissing = async (table, data) => {
  if (!supabase || _signedOut('INSERT', table)) return false
  const { error } = await _withTimeout(supabase.from(table).insert(data))
  if (!error || _isDuplicate(error)) return true
  console.error(`SB INSERT-IF-MISSING ${table}:`, error.message)
  const kind = _writeFailed('insert', table, error.message, error.code)
  if (_isRetryable(kind)) _enqueue({ kind: 'insertIfMissing', table, data })
  else _notifyDropped({ kind: 'insertIfMissing', table, data }, kind, error.message)
  return false
}

export const sbDelete = async (table, id) => {
  if (!supabase || _signedOut('DELETE', table)) return
  const { error } = await _withTimeout(supabase.from(table).delete().eq('id', id))
  if (error) { console.error(`SB DELETE ${table}:`, error.message); const kind=_writeFailed('delete', table, error.message, error.code); if(_isRetryable(kind)) _enqueue({ kind: 'delete', table, id }); else _notifyDropped({ kind: 'delete', table, id }, kind, error.message) }
}

// Conditional delete (delete-where) that, like sbDelete, reports failures
// through the central write-error hook — so cascade/by-column deletions are no
// longer a silent blind spot. op: 'eq' | 'in' | 'gte' | 'not_null'.
export const sbDeleteWhere = async (table, column, value, op = 'eq') => {
  if (!supabase || _signedOut('DELETE', table)) return
  let q = supabase.from(table).delete()
  if (op === 'in') q = q.in(column, value)
  else if (op === 'gte') q = q.gte(column, value)
  else if (op === 'not_null') q = q.not(column, 'is', null)
  else q = q.eq(column, value)
  const { error } = await _withTimeout(q)
  if (error) {
    console.error(`SB DELETE ${table} where ${column}:`, error.message); const kind=_writeFailed('delete', table, error.message, error.code)
    // Only re-queue targeted deletes; never replay bulk admin wipes (gte/not_null)
    // later, which could remove data added after the fact.
    if ((op === 'eq' || op === 'in') && _isRetryable(kind)) _enqueue({ kind: 'deleteWhere', table, column, value, op })
    else if (!_isRetryable(kind)) _notifyDropped({ kind: 'deleteWhere', table, column, value, op }, kind, error.message)
  }
}

export const sbList = async (table, opts = {}) => {
  if (!supabase) return []
  // Rebuild the query per attempt — a PostgREST builder can only be awaited once.
  const build = () => {
    let q = supabase.from(table).select(opts.select || '*')
    if (opts.order) q = q.order(opts.order, { ascending: opts.asc ?? false })
    if (opts.limit) q = q.limit(opts.limit)
    if (opts.eq) Object.entries(opts.eq).forEach(([col, val]) => { q = q.eq(col, val) })
    return q
  }
  // Retry transient read failures (a timeout or network blip on the constrained
  // PH<->server link). Previously ONE hiccup returned [], and the caller's
  // "only overwrite the cache if the server sent rows" guard then silently kept
  // the stale cached list — which is exactly how freshly-created rows (e.g. new
  // DRFs) went missing from the UI while sitting safely in the database. A read
  // that still fails after retries is recorded so sbLoadAll can flag it instead
  // of passing back a misleading empty array.
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await _sleep(400 * attempt)
    const { data, error } = await _withTimeout(build())
    if (!error) { _readFailures.delete(table); return data || [] }
    console.error(`SB LIST ${table} (attempt ${attempt + 1}/3):`, error.message)
  }
  _readFailures.add(table)
  return []
}

// Paged read for tables that can outgrow one request. PostgREST caps a single
// response, and a hard `limit` silently hides older rows: payables and check
// vouchers were loaded with limit 500, so the 501st bill vanished from the AP
// ledger without any warning. This pages through in 1000-row chunks (ordered by
// a stable key so pages don't overlap) up to a generous safety ceiling.
export const sbListAll = async (table, opts = {}) => {
  if (!supabase) return []
  const page = 1000, ceiling = opts.max || 20000
  const out = []
  for (let from = 0; from < ceiling; from += page) {
    let rows = null
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt) await _sleep(400 * attempt)
      let q = supabase.from(table).select(opts.select || '*')
      if (opts.order) q = q.order(opts.order, { ascending: opts.asc ?? false })
      q = q.order('id', { ascending: true }).range(from, from + page - 1)
      const { data, error } = await _withTimeout(q)
      if (!error) { rows = data || []; break }
      console.error(`SB LIST ${table} page ${from / page + 1} (attempt ${attempt + 1}/3):`, error.message)
    }
    if (rows == null) { _readFailures.add(table); return out }
    out.push(...rows)
    if (rows.length < page) break
  }
  _readFailures.delete(table)
  return out
}

// Concurrency-limited runner (preserves input order). sbLoadAll fires ~34 table
// reads; firing all at once floods a constrained connection (PH<->Singapore) so
// that a brief network hiccup stalls the whole batch to the 12s timeout at
// once, and failed writes pile up in the retry queue. Running a few at a time
// keeps the app resilient on flaky networks. It's a background refresh (the UI
// is already live from the IndexedDB cache), so pacing it is imperceptible.
const _mapLimit = async (thunks, limit) => {
  const results = new Array(thunks.length)
  let next = 0
  const worker = async () => {
    while (next < thunks.length) {
      const i = next++
      results[i] = await thunks[i]()
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, thunks.length) }, worker))
  return results
}

// billing_deductions row → the shape BillingView's Deductions list uses.
// status: 'Approved' (applied), 'Pending' (requested by a DEDUCTION_USERS user,
// amount unchanged until a Manager approves) or 'Rejected' (migration 20261022010000).
export const deductionFromSb = d => ({
  id: d.id, amount: Number(d.amount) || 0, reason: d.reason || '',
  status: d.status || 'Approved', requestedBy: d.recorded_by || '', requestedOn: String(d.recorded_at || '').slice(0, 10),
  approvedBy: (d.status || 'Approved') === 'Approved' ? (d.decided_by || d.recorded_by || '') : '',
  approvedOn: (d.status || 'Approved') === 'Approved' ? String(d.decided_at || d.recorded_at || '').slice(0, 10) : '',
  decidedBy: d.decided_by || '', decideNote: d.decide_note || '',
  amountBefore: Number(d.amount_before) || 0, amountAfter: Number(d.amount_after) || 0,
  reversedAt: d.reversed_at || null, reversedBy: d.reversed_by || '', reverseReason: d.reverse_reason || '',
})

export const sbLoadAll = async () => {
  if (!supabase) return null
  try {
    const [
      deals, jos, pcards, tasks, deptStatus,
      milestones, payments, expenses, inflows,
      prs, mreqs, breqs, addenda,
      cashPos, budgets, checklists, swatches, actLog, users, appSettings,
      drfs, inventory, stocklog, projRows,
      suppliers, subcontractors,
      payables, loans, loanPayments,
      swos, boqLibrary, standaloneBoqRows, checkVouchers, blockers, dailyLogs, ceReqs,
      commissionPayouts, tools, deliveryReceipts, payablePayments,
      billingDeductions
    ] = await _mapLimit([
      () => sbList('deals',                    { order: 'created_at', limit: 1000 }),
      () => sbList('job_orders',               { order: 'created_at', limit: 500 }),
      // Defensive limits below: none of these are expected to approach these
      // ceilings under normal use, but an unbounded fetch is exactly the shape
      // of bug that silently grew suppliers/subcontractors to 60,000+/10,000+
      // rows before anyone noticed — a limit turns a future repeat of that into
      // a visibly-missing-data bug instead of an invisible, ever-slower one.
      () => sbList('project_cards',            { order: 'created_at', limit: 1000 }),
      () => sbList('project_card_dept_tasks',  { order: 'sort_order', asc: true, limit: 5000 }),
      () => sbList('project_card_dept_status', { limit: 2000 }),
      () => sbList('billing_milestones',       { order: 'created_at', limit: 2000 }),
      () => sbList('billing_payments',         { order: 'created_at', limit: 5000 }),
      () => sbList('expenses',                 { order: 'date',       limit: 1000 }),
      () => sbList('inflows',                  { order: 'date',       limit: 1000 }),
      // Every PO line, paged: 2,400+ exist and 600+ are added a month. A 500 cap
      // hid older lines and made each device re-push its cached copies of them
      // as "local-only" (the auto-sync after load), which can overwrite newer rows.
      () => sbListAll('purchase_requests',     { order: 'created_at' }),
      () => sbList('material_requests',        { order: 'created_at', limit: 500 }),
      () => sbList('budget_requests',          { order: 'created_at', limit: 500 }),
      () => sbList('addenda',                  { order: 'created_at', limit: 500 }),
      () => sbList('cash_positions',           { order: 'date',       limit: 2000 }),
      () => sbList('project_budgets',          { limit: 1000 }),
      () => sbList('checklists',               { order: 'sort_order', asc: true, limit: 1000 }),
      () => sbList('swatches',                 { order: 'created_at', limit: 500 }),
      () => sbList('activity_log',             { order: 'created_at', limit: 200 }),
      // Explicit column list, NOT '*' — password_hash's column-level SELECT was
      // revoked from anon/authenticated (migration 017), and PostgREST returns
      // a flat 403 "permission denied" for select=* the moment ANY column in
      // the table lacks a grant for the caller's role, even if every other
      // column is readable. This was silently breaking every user_profiles
      // load (empty `users` array on every session) until fixed 2026-07-03.
      () => sbList('user_profiles',            { select: 'id,username,name,role,title,status,email,created_at', order: 'role', limit: 500 }),
      () => sbList('app_settings',             { limit: 200 }),
      () => sbList('design_requests',          { order: 'created_at', limit: 2000 }),
      () => sbList('inventory_items',          { order: 'created_at', limit: 2000 }),
      () => sbList('stock_movements',          { order: 'created_at', limit: 5000 }),
      () => sbList('projects',                 { limit: 1000 }),
      () => sbList('suppliers',       { order: 'company_name', asc: true, limit: 2000 }),
      () => sbList('subcontractors',  { order: 'company_name', asc: true, limit: 2000 }),
      () => sbListAll('payables',        { order: 'created_at' }),
      () => sbList('loans',           { order: 'created_at', limit: 200 }),
      () => sbList('loan_payments',   { order: 'date',        limit: 1000 }),
      () => sbListAll('subcon_work_orders', { order: 'created_at' }),
      () => sbList('boq_library',        { order: 'name', asc: true, limit: 2000 }),
      () => sbList('standalone_boqs',    { order: 'updated_at', limit: 2000 }),
      () => sbListAll('check_vouchers',     { order: 'date' }),
      () => sbList('project_blockers',   { order: 'created_at', limit: 1000 }),
      () => sbList('daily_logs',         { order: 'log_date', limit: 1000 }),
      () => sbList('ce_requests',        { order: 'created_at', limit: 1000 }),
      () => sbList('commission_payouts', { order: 'created_at', limit: 2000 }),
      () => sbList('tools',              { order: 'created_at', limit: 2000 }),
      () => sbList('delivery_receipts',  { order: 'dr_date', limit: 2000 }),
      () => sbListAll('payable_payments', { order: 'pay_date' }),
      // Written only by the record/approve/reject/reverse_billing_deduction RPCs
      // (migrations 20261020060000 / 20261022010000); kept forever, pending,
      // rejected and reversed rows included.
      () => sbList('billing_deductions', { order: 'recorded_at', asc: true, limit: 5000 }),
    ], 6)

    // Build pcards object with departments embedded
    const DEPT_ORDER = ['Sales','Design','QS','Procurement','Operations','Finance']
    const pcardsObj = {}
    pcards.forEach(card => {
      pcardsObj[card.deal_id] = {
        ...card,
        dealId: card.deal_id,
        aeAssigned: card.ae_assigned || '',
        pm1: card.pm1 || '',
        pm2: card.pm2 || '',
        pm3: card.pm3 || '',
        designer: card.designer || '',
        coordinator: card.coordinator || '',
        awardDate: card.award_date || null,
        targetDays: card.target_days || null,
        targetEndDate: card.target_end_date || null,
        tatCategory: card.tat_category || '',
        tatSetBy: card.tat_set_by || null,
        tatSetAt: card.tat_set_at || null,
        manualProgress: card.manual_progress != null ? card.manual_progress : null,
        progressSetBy: card.progress_set_by || null,
        progressSetAt: card.progress_set_at || null,
        warehouseOnly: card.warehouse_only || false,
        // Project status flag (On hold, Back job…): set only through set_project_status.
        siteStatus: card.site_status || null,
        siteStatusNote: card.site_status_note || null,
        siteStatusBy: card.site_status_by || null,
        siteStatusAt: card.site_status_at || null,
        departments: Object.fromEntries(DEPT_ORDER.map(d => [d, { done: false, doneAt: null, doneBy: null, tasks: [] }]))
      }
    })
    tasks.forEach(t => {
      const card = Object.values(pcardsObj).find(c => c.id === t.card_id)
      if (card?.departments?.[t.department])
        card.departments[t.department].tasks.push({ id: t.id, text: t.task_text, done: t.done, doneAt: t.done_at, doneBy: t.done_by })
    })
    deptStatus.forEach(ds => {
      const card = Object.values(pcardsObj).find(c => c.id === ds.card_id)
      if (card?.departments?.[ds.department])
        Object.assign(card.departments[ds.department], { done: ds.done, doneAt: ds.done_at, doneBy: ds.done_by, statusId: ds.id })
    })

    // Embed payments into milestones (convert snake_case → camelCase for payment fields)
    const billingsArr = milestones.map(m => ({
      ...m, dealId: m.deal_id,
      payments: payments.filter(p => p.milestone_id === m.id).map(p => ({
        ...p, milestoneId: p.milestone_id, refNo: p.ref_no, recordedBy: p.recorded_by
      })),
      deductions: (billingDeductions || []).filter(d => d.milestone_id === m.id).map(deductionFromSb),
    }))

    // Key objects
    const budgetsObj  = Object.fromEntries(budgets.map(b  => [b.deal_id, b]))
    const cashPosObj  = Object.fromEntries(cashPos.map(c  => [c.date, c]))

    // Standalone BOQs live one-row-per-BOQ in their own table (migration 051).
    // Map snake_case columns back to the camelCase shape the app/UI uses.
    const standaloneBoqs = (standaloneBoqRows || []).map(r => ({
      id: r.id,
      title: r.title || '',
      location: r.location || '',
      quotationNo: r.quotation_no || '',
      boqDate: r.boq_date || '',
      items: Array.isArray(r.items) ? r.items : [],
      sections: Array.isArray(r.sections) ? r.sections : [],
      vatEnabled: r.vat_enabled !== false,
      discount: r.discount || '',
      markupPct: r.markup_pct || '',
      createdBy: r.created_by || '',
      createdAt: r.created_at || '',
      updatedAt: r.updated_at || ''
    }))

    const settingsObj = Object.fromEntries((appSettings||[]).map(s => [s.key, s.value]))
    const projsObj    = Object.fromEntries((projRows||[]).map(r => [r.deal_id, r.data]))

    // Embed loan_payments into loans (draws / payments, see loanFromSb)
    const loansArr = loans.map(l => loanFromSb(l, loanPayments))

    return { deals, jos, pcards: pcardsObj, billings: billingsArr, exps: expenses, inflows,
             prs, mreqs, breqs, addenda, cashPositions: cashPosObj, budgets: budgetsObj,
             checklist: checklists, swatches, actLog, users, settings: settingsObj,
             drfs, inventory, stocklog, projs: projsObj, suppliers, subcontractors,
             payables, loans: loansArr, swos, boqLibrary, standaloneBoqs, checkVouchers, blockers, dailyLogs, ceReqs,
             commissionPayouts, tools, drs: deliveryReceipts, payablePayments,
             _failed: consumeReadFailures() }
  } catch (err) {
    console.error('sbLoadAll failed:', err)
    return null
  }
}

export const sbClear = async (table) => {
  if (!supabase) return
  const { error } = await _withTimeout(supabase.from(table).delete().not('id', 'is', null))
  if (error) { console.error(`SB CLEAR ${table}:`, error.message); _writeFailed('delete', table, error.message, error.code) }
}

export const sbSubscribe = (channel, table, callback) => {
  if (!supabase) return null
  // Remove any existing channel with this name before re-subscribing to avoid
  // "cannot add postgres_changes callbacks after subscribe()" crash on re-render
  const existing = supabase.getChannels().find(c => c.topic === `realtime:${channel}`)
  if (existing) supabase.removeChannel(existing)
  return supabase.channel(channel)
    .on('postgres_changes', { event: '*', schema: 'public', table }, callback)
    .subscribe()
}

// ── FILE STORAGE (Supabase Storage bucket: "fabhub-files") ───────────────────
// Bucket must be created in Supabase dashboard with public access enabled.
// Path convention: deals/{dealId}/{filename}  |  jos/{joId}/{filename}

export const sbUploadFile = async (folder, file) => {
  if (!supabase) return null
  const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_')
  const path = `${folder}/${Date.now()}_${safeName}`
  const { data, error } = await supabase.storage
    .from('fabhub-files')
    .upload(path, file, { upsert: false })
  if (error) { console.error('SB UPLOAD:', error.message); return null }
  return data?.path || path
}

export const sbDeleteFile = async (path) => {
  if (!supabase) return
  const { error } = await supabase.storage.from('fabhub-files').remove([path])
  if (error) console.error('SB DELETE FILE:', error.message)
}

export const sbGetPublicUrl = (path) => {
  if (!supabase) return null
  const { data } = supabase.storage.from('fabhub-files').getPublicUrl(path)
  return data?.publicUrl || null
}

export const sbListFiles = async (folder) => {
  if (!supabase) return []
  const { data, error } = await supabase.storage.from('fabhub-files').list(folder, {
    sortBy: { column: 'created_at', order: 'desc' }
  })
  if (error) { console.error('SB LIST FILES:', error.message); return [] }
  return (data || []).filter(f => f.name !== '.emptyFolderPlaceholder')
}

// ── CRASH TELEMETRY (best-effort, fail-safe) ─────────────────────────────────
// Records render crashes caught by the app's error boundaries into a
// `client_errors` table so production crashes are visible instead of relying on
// a user to screenshot and forward them. This path is deliberately isolated
// from every other write helper: it must NEVER throw, NEVER enqueue into the
// offline sync queue (a crash report is disposable — it must not compete with
// real user data for retries), and must silently no-op if the table doesn't
// exist yet (i.e. migration 027 hasn't been applied). Until that migration is
// run, calling this is completely harmless — the insert 404s and is swallowed.
let _lastErrKey = null, _lastErrAt = 0
export const logClientError = (err, info, view) => {
  try {
    if (!supabase) return
    const message = (err && (err.message || String(err))) || 'Unknown error'
    const stack = (err && err.stack) || ''
    // Dedupe: a render error often re-throws in a tight loop. Skip an identical
    // message fired within 10s so one crash can't spam the table (or the
    // network) hundreds of times.
    const key = `${view}|${message}`
    const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : 0
    if (key === _lastErrKey && now - _lastErrAt < 10000) return
    _lastErrKey = key; _lastErrAt = now
    const row = {
      message: message.slice(0, 2000),
      stack: stack.slice(0, 8000),
      component_stack: ((info && info.componentStack) || '').slice(0, 8000),
      view: (view || '').slice(0, 120),
      url: (typeof location !== 'undefined' && location.href) || '',
      user_agent: (typeof navigator !== 'undefined' && navigator.userAgent) || '',
    }
    // Fire and forget — bare insert, no _withTimeout/_enqueue, all errors eaten.
    Promise.resolve(supabase.from('client_errors').insert(row))
      .then(({ error }) => { if (error) console.warn('client_errors log skipped:', error.message) })
      .catch(() => {})
  } catch (_) { /* telemetry must never break the crash handler */ }
}


// ─── Loans (Executive › Loans) ──────────────────────────────────────────────
// One loan row + its loan_payments rows → the shape LoansView uses: credit
// lines carry draws (money in) and payments; bank loans carry payments.
// Migration 20261108010000 added kind / credit_limit / first_due and, on
// loan_payments, entry_type / principal / interest / bank / cash_key / note.
const _ln = v => Number(v) || 0
export const loanEntryFromSb = p => ({
  id: p.id, loanId: p.loan_id, type: p.entry_type || 'payment', date: p.date || null,
  amount: _ln(p.amount), principal: _ln(p.principal), interest: _ln(p.interest),
  bank: p.bank || '', cashKey: p.cash_key || '', cashDate: p.cash_date || null,
  note: p.note || '', recordedBy: p.recorded_by || '', createdAt: p.created_at || null,
})
export const loanFromSb = (l, payments = []) => {
  const entries = (payments || []).filter(p => p.loan_id === l.id).map(loanEntryFromSb)
    .sort((a, b) => String(a.date).localeCompare(String(b.date)))
  return {
    ...l,
    kind: l.kind || 'bank_loan', name: l.name || '', lender: l.lender || '',
    limit: _ln(l.credit_limit), principal: _ln(l.principal),
    disbursedDate: l.disbursed_date || null, termMonths: _ln(l.term_months),
    interestRate: _ln(l.interest_rate), monthlyPayment: _ln(l.monthly_payment),
    firstDue: l.first_due || null, status: l.status || 'Active', notes: l.notes || '',
    draws: entries.filter(e => e.type === 'draw'),
    payments: entries.filter(e => e.type !== 'draw'),
  }
}
export const loanToSb = l => ({
  id: l.id, kind: l.kind === 'credit_line' ? 'credit_line' : 'bank_loan',
  lender: l.lender || '', name: l.name || '', type: l.kind === 'credit_line' ? 'Credit line' : 'Bank loan',
  credit_limit: l.kind === 'credit_line' ? (_ln(l.limit) || null) : null,
  // loans.principal is NOT NULL (default 0) in production. A credit line has no
  // principal of its own (its balance is draws − repayments), so it sends 0;
  // sending null refused every credit-line save.
  principal: l.kind === 'credit_line' ? 0 : _ln(l.principal),
  disbursed_date: l.disbursedDate || null, term_months: _ln(l.termMonths) || null,
  interest_rate: _ln(l.interestRate) || null, monthly_payment: _ln(l.monthlyPayment) || null,
  first_due: l.firstDue || null, status: l.status || 'Active', notes: l.notes || '',
})
export const loanEntryToSb = e => ({
  id: e.id, loan_id: e.loanId, entry_type: e.type === 'draw' ? 'draw' : 'payment', date: e.date || null,
  amount: e.type === 'draw' ? _ln(e.amount) : _ln(e.principal) + _ln(e.interest),
  principal: e.type === 'draw' ? _ln(e.amount) : _ln(e.principal), interest: e.type === 'draw' ? 0 : _ln(e.interest),
  bank: e.bank || '', cash_key: e.cashKey || null, cash_date: e.cashDate || null, note: e.note || '',
})

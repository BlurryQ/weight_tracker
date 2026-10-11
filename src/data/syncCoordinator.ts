import type { PersistedState, ServerContact, SyncAuth } from '../store/types'
import type { Action } from '../store/reducer'
import { hasLocalData } from './localCache'
import { mergeRemote } from './merge'
import { deadLetterCount, enqueue, onQueueChange, peekAll, queueLength } from './queue'
import { drainQueue, pullRemote } from './sync'

/** What AuthGate knows about the session — the raw input to setAuth below. */
export type AuthState =
  | { kind: 'local-only' }
  | { kind: 'unknown' }
  | { kind: 'signed-out' }
  | { kind: 'signed-in'; userId: string }

/** Classifies a supabase.auth.getSession() result. An error means supabase-js couldn't tell
 * (it hands back `{ session: null, error }` when an expired token's refresh fails offline), which
 * is 'unknown' — never 'signed-out', or a flaky network would bounce the user to sign-in. */
export function authFromGetSession(result: {
  data: { session: { user: { id: string } } | null }
  error: unknown
}): AuthState {
  if (result.error) return { kind: 'unknown' }
  return result.data.session ? { kind: 'signed-in', userId: result.data.session.user.id } : { kind: 'signed-out' }
}

/** The user id this device's local data belongs to. Recorded the first time a session is seen
 * (including the first one after upgrading to a build with this key, which adopts the account
 * already in use), and only replaced when a different user signs in on a device with nothing
 * local to protect. */
const OWNER_KEY = 'wt.owner'

function readOwner(): string | null {
  try {
    return localStorage.getItem(OWNER_KEY)
  } catch {
    return null
  }
}

function writeOwner(userId: string): void {
  try {
    localStorage.setItem(OWNER_KEY, userId)
  } catch {
    // Can't remember the owner — the mismatch guard just won't fire on this device. Better than
    // refusing to sync at all.
  }
}

export interface SyncHost {
  /** The current local persisted state, as of now (read after the fetch returns, not before). */
  getLocal(): PersistedState
  /** Applies a merged snapshot through the app's own dispatch, so it's saved to the local cache
   * (and whatever the merge just queued gets a drain). */
  hydrate(state: Partial<PersistedState>): void
  /** Raw reducer dispatch for the sync-status UI state (no side effects). */
  emit(action: Action): void
  isOnline(): boolean
}

export interface SyncCoordinator {
  /** Feeds in the latest auth state; resolves the account-mismatch guard and, if this unlocked
   * syncing (boot, sign-in, token refreshed after being 'unknown'), runs a full sync. The returned
   * promise settles once that sync has. */
  setAuth(auth: AuthState): Promise<void>
  /** Pull + merge + drain — boot, foreground, regained connectivity, and every auth change that
   * allows it. A no-op while signed out or mismatched. */
  sync(): Promise<void>
  /** Sends whatever's queued, if there's a confirmed session to send it under. After every write. */
  drain(): Promise<void>
  /** Mirrors the queue's pending/dead-letter counts into UI state. Returns an unsubscribe. */
  watchQueue(): () => void
}

/** The one place that decides when to talk to Supabase, and turns what happened into the sync
 * status inputs in UI state. Plain TS (no React) so the whole pull/merge/drain/auth dance is
 * testable in node; AppProvider just wires it to the auth context, the window and dispatch. */
export function createSyncCoordinator(host: SyncHost): SyncCoordinator {
  // null until AuthGate's first answer, so that first setAuth always counts as a change.
  let auth: SyncAuth | null = null
  let contact: ServerContact = 'none'
  // Bumped on every auth change, so a pull that was in flight across one (e.g. started signed in
  // as A, returns after B signed in) is dropped rather than merged into the wrong account.
  let generation = 0

  // Pull in 'unknown' too: fetchAll's own getSession either succeeds (the token refreshed after
  // all) or fails honestly into "offline". Drain only with a confirmed session — see drainQueue.
  const canPull = () => auth === 'signed-in' || auth === 'unknown' || auth === 'local-only'
  const canDrain = () => auth === 'signed-in' || auth === 'local-only'

  function setAuthState(next: SyncAuth) {
    auth = next
    generation++
    host.emit({ type: 'SET_SYNC_AUTH', auth: next })
  }

  /** Records one real round-trip's result. Returns true on the failed -> ok transition, which
   * is the cue to re-run a full sync: whatever failed before (a pull, most likely) gets retried
   * now the server is answering, instead of waiting for the next foreground. */
  function setContact(next: ServerContact): boolean {
    const recovered = contact === 'failed' && next === 'ok'
    contact = next
    host.emit({ type: 'SET_SERVER_CONTACT', contact: next })
    return recovered
  }

  async function drain(): Promise<void> {
    // Empty queue: nothing to send, and nothing to learn ('idle' never moves the status) — so skip
    // even the SET_DRAINING pair, which would otherwise fire on every keypad tap (every dispatch
    // drains).
    if (!canDrain() || !host.isOnline() || queueLength() === 0) return
    const gen = generation
    host.emit({ type: 'SET_DRAINING', draining: true })
    const outcome = await drainQueue()
    if (outcome === 'busy') return // the drain already running owns `draining` and the result
    host.emit({ type: 'SET_DRAINING', draining: false })
    if (gen !== generation) return
    if (outcome === 'sent' && setContact('ok')) await sync()
    else if (outcome === 'failed') setContact('failed')
    // 'idle' sent nothing: no evidence either way, so the status stays what it was.
  }

  async function sync(): Promise<void> {
    if (!canPull()) return
    const gen = generation
    const result = await pullRemote()
    if (gen !== generation) return
    switch (result.kind) {
      case 'ok': {
        // Whose rows are these? Usually already settled by setAuth, but a pull made while 'unknown'
        // (the stored token refreshed inside fetchAll) is the first sight of the session's user —
        // check it before merging anything, and promote 'unknown' to 'signed-in' so the drain
        // below isn't left waiting on a TOKEN_REFRESHED event to unlock it.
        if (auth !== 'local-only') {
          const verdict = resolveSignedIn(result.userId)
          if (verdict === 'mismatch') {
            enterMismatch()
            return
          }
          if (auth !== 'signed-in') setAuthState('signed-in')
        }
        setContact('ok')
        // Read the queue and local state now, not before the fetch: writes made while it was in
        // flight must count as pending / local, or the merge would clobber them. Local-only rows
        // (e.g. everything written while signed out) come back as uploads to queue.
        const { state: merged, enqueue: toUpload } = mergeRemote(host.getLocal(), result.remote, peekAll())
        for (const op of toUpload) enqueue(op)
        host.hydrate(merged)
        break
      }
      case 'signed-out':
        // getSession answered cleanly with no session — trust it over a stale 'unknown'.
        // (AuthGate's SIGNED_OUT listener normally gets here first.)
        setAuthState('signed-out')
        return
      case 'failed':
        setContact('failed')
        break
      case 'unconfigured':
        break
    }
    await drain()
  }

  /** The account-mismatch guard. A session for the recorded owner (or the first session ever seen
   * here) is fine; so is a different user on a device with nothing local to protect, who then
   * becomes the owner. A different user on a device holding someone's data is a mismatch: their
   * account must not receive this device's queue or merged rows, and this device's data must not
   * be overwritten with theirs. No resolution UI — signing back in as the owner resumes sync. */
  function resolveSignedIn(userId: string): 'signed-in' | 'mismatch' {
    const owner = readOwner()
    if (owner && owner !== userId && hasLocalData()) return 'mismatch'
    if (owner !== userId) writeOwner(userId)
    return 'signed-in'
  }

  function enterMismatch() {
    setAuthState('mismatch')
    setContact('none')
    host.emit({
      type: 'SHOW_TOAST',
      message: "Different account from this device's data — not syncing. Local data left untouched.",
    })
  }

  async function setAuth(next: AuthState): Promise<void> {
    const resolved: SyncAuth = next.kind === 'signed-in' ? resolveSignedIn(next.userId) : next.kind
    if (resolved === auth) return
    if (resolved === 'mismatch') {
      enterMismatch()
      return
    }
    setAuthState(resolved)
    // A new account context starts over at "checking": the last round-trip was someone else's,
    // or from before the session lapsed.
    setContact('none')
    await sync()
  }

  function watchQueue(): () => void {
    const push = () => host.emit({ type: 'SET_QUEUE_COUNTS', pending: queueLength(), deadLetters: deadLetterCount() })
    push()
    return onQueueChange(push)
  }

  return { setAuth, sync, drain, watchQueue }
}

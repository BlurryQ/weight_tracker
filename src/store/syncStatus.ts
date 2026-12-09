import type { UiState } from './types'

export type SyncStatusKind = 'signed-out' | 'mismatch' | 'rejected' | 'offline' | 'checking' | 'synced' | 'local-only'

export interface SyncStatus {
  kind: SyncStatusKind
  message: string
  /** A CSS colour (always an existing variable) for the dot. */
  color: string
  /** Tapping the dot should open sign-in rather than just toast the message. */
  opensSignIn: boolean
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

/** The Today sync dot's one honest status, derived in precedence order — the first that applies
 * wins:
 * 1. signed-out — no session at all. Nothing can sync until the user signs in, so this outranks
 *    everything else, and tapping the dot opens sign-in.
 * 2. mismatch — signed in as someone other than the user this device's data belongs to; sync is
 *    paused (see syncCoordinator.ts). Also opens sign-in, the one fix that needs no new UI.
 * 3. rejected — the server permanently refused some writes (dead-lettered). Not transient, so it
 *    outranks "offline". Tapping the dot moves them back into the queue for another round of
 *    tries (see SyncDot / retryDeadLetters).
 * 4. offline — the latest real round-trip failed, or writes are queued that no drain is currently
 *    sending (e.g. written with navigator.onLine false, or while the token couldn't refresh).
 * 5. checking — no round-trip has succeeded yet this session (boot, or just after an auth change).
 *    Neutral grey: not known to be bad, just not yet known to be good.
 * 6. synced — a real round-trip succeeded, nothing has failed since, and nothing is queued.
 *
 * Green is only ever reached through serverContact === 'ok', which only a successful pull or a
 * drain that actually sent something can set. local-only (no Supabase configured) sits outside
 * the ladder: there's no server to be in or out of sync with. */
export function deriveSyncStatus(
  s: Pick<UiState, 'syncAuth' | 'serverContact' | 'pendingCount' | 'deadLetterCount' | 'draining'>,
): SyncStatus {
  if (s.syncAuth === 'local-only') {
    return { kind: 'local-only', message: 'Local-only — no sync server configured', color: 'var(--text-dim)', opensSignIn: false }
  }
  if (s.syncAuth === 'signed-out') {
    return {
      kind: 'signed-out',
      message: 'Signed out — tap to sign in. Changes are kept on this device.',
      color: 'var(--amber)',
      opensSignIn: true,
    }
  }
  if (s.syncAuth === 'mismatch') {
    return {
      kind: 'mismatch',
      message: "Signed in to a different account than this device's data — not syncing. Tap to sign in.",
      color: 'var(--sign-bad)',
      opensSignIn: true,
    }
  }
  if (s.deadLetterCount > 0) {
    return {
      kind: 'rejected',
      message: `${plural(s.deadLetterCount, 'change')} rejected by the server — tap to retry`,
      color: 'var(--sign-bad)',
      opensSignIn: false,
    }
  }
  const unsent = s.pendingCount > 0 && !s.draining
  if (s.serverContact === 'failed' || unsent) {
    return {
      kind: 'offline',
      message:
        s.pendingCount > 0
          ? `Not synced — ${plural(s.pendingCount, 'change')} saved on this device`
          : "Can't reach the server — showing this device's copy",
      color: 'var(--amber)',
      opensSignIn: false,
    }
  }
  // Writes mid-drain on an otherwise healthy connection: in flight, not stuck, but not synced yet
  // either — so the same neutral grey as boot, rather than claiming green before the server has
  // answered. (Brief: a drain either empties the queue or fails into "offline" above.)
  if (s.pendingCount > 0) {
    return { kind: 'checking', message: 'Syncing…', color: 'var(--text-dim)', opensSignIn: false }
  }
  if (s.serverContact === 'none') {
    return { kind: 'checking', message: 'Checking sync…', color: 'var(--text-dim)', opensSignIn: false }
  }
  return { kind: 'synced', message: 'Synced', color: 'var(--sign-good)', opensSignIn: false }
}

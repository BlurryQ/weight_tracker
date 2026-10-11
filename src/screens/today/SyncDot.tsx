import { useAuth } from '../../data/AuthGate'
import { useApp } from '../../store/AppContext'
import { deriveSyncStatus } from '../../store/syncStatus'

/** Today's sync indicator. Everything it shows comes from deriveSyncStatus (store/syncStatus.ts)
 * over UI state — no localStorage reads here. Tapping it toasts the status, except when the fix
 * is signing in (signed out, or signed in as the wrong account), where it opens the sign-in
 * sheet instead. */
export function SyncDot() {
  const { state, dispatch } = useApp()
  const { openSignIn } = useAuth()
  const status = deriveSyncStatus(state)

  return (
    <button
      type="button"
      aria-label={status.message}
      title={status.message}
      onClick={() => (status.opensSignIn ? openSignIn() : dispatch({ type: 'SHOW_TOAST', message: status.message }))}
      style={{ padding: 4, margin: -4, background: 'none', border: 0, cursor: 'pointer', display: 'inline-flex' }}
    >
      <span
        className={status.kind === 'signed-out' ? 'sync-dot-signin' : undefined}
        style={{
          width: 6,
          height: 6,
          borderRadius: '50%',
          background: status.color,
          display: 'inline-block',
          transition: 'background 240ms ease',
        }}
      />
    </button>
  )
}

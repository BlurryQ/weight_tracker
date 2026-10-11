import { createContext, useCallback, useContext, useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react'
import type { Session } from '@supabase/supabase-js'
import { Capacitor } from '@capacitor/core'
import { supabase, supabaseConfigured } from './supabaseClient'
import { hasLocalData } from './localCache'
import { authFromGetSession, type AuthState } from './syncCoordinator'

// Must also be added to Supabase Dashboard -> Authentication -> URL Configuration -> Redirect
// URLs, and matches the intent-filter in android/app/src/main/AndroidManifest.xml.
const NATIVE_REDIRECT_URL = 'weighttracker://login-callback'

interface AuthContextValue {
  auth: AuthState
  /** Opens the magic-link form as a sheet over the app (the soft-signed-out path). */
  openSignIn: () => void
}

const AuthContext = createContext<AuthContextValue | null>(null)

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used within AuthGate')
  return ctx
}

/** Owns the Supabase session for the whole app. If Supabase isn't configured yet (no
 * .env.local), the app runs anyway in local-only mode — every data/api.ts call already checks
 * `supabaseConfigured` and no-ops, so this is a safe default for local development.
 *
 * Signed out is *soft* whenever this device has local data: the app keeps rendering and working
 * locally (writes keep queueing), the Today sync dot says "signed out", and tapping it opens the
 * same magic-link form as a sheet. The full-screen gate is only for a device with nothing on it
 * to protect (a fresh install). Before this, a non-retryable token-refresh failure — which makes
 * supabase-js drop the session and fire SIGNED_OUT — replaced the whole app with the sign-in
 * screen, locking the user out of their own weigh-ins until the email arrived. */
export function AuthGate({ children }: { children: ReactNode }) {
  // 'checking' only until the first getSession answers; null children render meanwhile, as before.
  const [auth, setAuth] = useState<AuthState | 'checking'>(supabaseConfigured ? 'checking' : { kind: 'local-only' })
  // Sampled whenever auth changes (not on every render) — it reads localStorage.
  const [localData, setLocalData] = useState(false)
  const [sheetOpen, setSheetOpen] = useState(false)
  const [linkError, setLinkError] = useState<string | null>(null)

  const apply = useCallback((next: AuthState) => {
    setLocalData(hasLocalData())
    setAuth(next)
    if (next.kind === 'signed-in') setSheetOpen(false)
  }, [])

  useEffect(() => {
    if (!supabaseConfigured) return
    void supabase.auth
      .getSession()
      .then((result: { data: { session: Session | null }; error: unknown }) => apply(authFromGetSession(result)))
    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      // INITIAL_SESSION is skipped: getSession above already answers it, and supabase-js emits it
      // with a null session when the stored token's refresh fails offline — which must stay
      // 'unknown', not become a sign-out. A real sign-out arrives as SIGNED_OUT.
      if (event === 'INITIAL_SESSION') return
      if (event === 'SIGNED_OUT') apply({ kind: 'signed-out' })
      else if (session) apply({ kind: 'signed-in', userId: session.user.id })
    })
    return () => sub.subscription.unsubscribe()
  }, [apply])

  // Native only: the magic-link email opens weighttracker://login-callback?code=... directly
  // (see emailRedirectTo below) instead of a browser URL, so there's no page load for
  // supabase-js to auto-detect the session from — this listener is the deep-link equivalent.
  // It lives here, above both the full-screen gate and the app, so it's live in every state —
  // including soft signed-out, where the link is requested from the sheet inside the app.
  useEffect(() => {
    if (!supabaseConfigured || !Capacitor.isNativePlatform()) return
    let sub: { remove: () => void } | undefined
    void import('@capacitor/app').then(({ App }) => {
      App.addListener('appUrlOpen', ({ url }) => {
        if (!url.startsWith(NATIVE_REDIRECT_URL)) return
        const code = new URL(url).searchParams.get('code')
        if (!code) return
        void supabase.auth.exchangeCodeForSession(code).then(({ error }) => {
          if (error) setLinkError(error.message)
        })
      }).then((handle) => {
        sub = handle
      })
    })
    return () => sub?.remove()
  }, [])

  const openSignIn = useCallback(() => {
    setLinkError(null)
    setSheetOpen(true)
  }, [])

  const value = useMemo(() => (auth === 'checking' ? null : { auth, openSignIn }), [auth, openSignIn])

  if (!value) return null
  if (value.auth.kind === 'signed-out' && !localData) {
    return (
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          height: '100%',
          padding: 24,
          gap: 16,
          textAlign: 'center',
        }}
      >
        <div
          style={{
            font: '700 25px/1 "Barlow Condensed", sans-serif',
            letterSpacing: '0.02em',
            textTransform: 'uppercase',
            color: 'var(--text-primary)',
          }}
        >
          Weight Tracker
        </div>
        <SignInForm externalError={linkError} />
      </div>
    )
  }

  return (
    <AuthContext.Provider value={value}>
      {children}
      {sheetOpen && (
        <SignInSheet onClose={() => setSheetOpen(false)} externalError={linkError} />
      )}
    </AuthContext.Provider>
  )
}

/** The in-app sign-in sheet: same shell as EntrySheet (scrim + bottom sheet), wrapping the same
 * form the full-screen gate uses. Closes itself once a session arrives (see apply above). Also
 * reachable while signed in as the wrong account (the mismatch dot): signing in as the right one
 * replaces that session. */
function SignInSheet({ onClose, externalError }: { onClose: () => void; externalError: string | null }) {
  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 200 }}>
      <div onClick={onClose} style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,.62)' }} />
      <div
        style={{
          position: 'absolute',
          left: '50%',
          bottom: 0,
          transform: 'translateX(-50%)',
          width: '100%',
          maxWidth: 430,
          background: 'var(--surface)',
          borderRadius: '26px 26px 0 0',
          padding: '20px 20px 34px',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 14,
          textAlign: 'center',
        }}
      >
        <div
          style={{
            font: '700 19px/1 "Barlow Condensed", sans-serif',
            letterSpacing: '0.02em',
            textTransform: 'uppercase',
            color: 'var(--text-primary)',
          }}
        >
          Sign in to sync
        </div>
        <p style={{ margin: 0, font: '500 10.5px "IBM Plex Mono", monospace', color: 'var(--text-muted)', maxWidth: 300 }}>
          Everything you've logged is kept on this device and uploads once you're back in.
        </p>
        <SignInForm externalError={externalError} fieldBackground="var(--raised)" />
      </div>
    </div>
  )
}

/** The magic-link form, shared by the full-screen gate and the in-app sheet. `externalError`
 * carries a failure from the native deep-link exchange, which happens outside this component.
 * `fieldBackground` lifts the input off the sheet, which is itself --surface. */
function SignInForm({
  externalError,
  fieldBackground = 'var(--surface)',
}: {
  externalError: string | null
  fieldBackground?: string
}) {
  const [email, setEmail] = useState('')
  const [sent, setSent] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function sendLink(e: FormEvent) {
    e.preventDefault()
    setError(null)
    const emailRedirectTo = Capacitor.isNativePlatform() ? NATIVE_REDIRECT_URL : window.location.origin
    const { error } = await supabase.auth.signInWithOtp({ email, options: { emailRedirectTo } })
    if (error) setError(error.message)
    else setSent(true)
  }

  const shownError = error ?? externalError

  if (sent) {
    return (
      <p style={{ font: '500 11px "IBM Plex Mono", monospace', color: 'var(--text-muted)', maxWidth: 280 }}>
        Check your email for a sign-in link.
        {shownError && <span style={{ display: 'block', marginTop: 8, color: 'var(--red)' }}>{shownError}</span>}
      </p>
    )
  }

  return (
    <form onSubmit={sendLink} style={{ display: 'flex', flexDirection: 'column', gap: 10, width: '100%', maxWidth: 280 }}>
      <input
        type="email"
        required
        placeholder="you@example.com"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        style={{
          padding: '12px 14px',
          borderRadius: 14,
          background: fieldBackground,
          border: '1.5px solid var(--divider)',
          font: '500 13px "IBM Plex Mono", monospace',
        }}
      />
      <button
        type="submit"
        style={{
          padding: '13px 0',
          borderRadius: 999,
          background: 'var(--lime)',
          color: '#0b0c0b',
          font: '700 13px/1 "Barlow Condensed", sans-serif',
          letterSpacing: '0.18em',
          textTransform: 'uppercase',
          cursor: 'pointer',
        }}
      >
        Send me a link
      </button>
      {shownError && <p style={{ font: '500 10px "IBM Plex Mono", monospace', color: 'var(--red)' }}>{shownError}</p>}
    </form>
  )
}

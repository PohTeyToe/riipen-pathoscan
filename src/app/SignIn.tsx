import { useEffect, useState, type FormEvent } from 'react'
import { keepsSignIn, MIXED, MIXED_PHONE, sendCode, signInTrouble, testServer, verifyCode, whenLate, whose, type SignInTrouble } from './sync'

/** A browser that refuses localStorage keeps no sign-in, so no code can work: said once, and no code is asked for. */
const NO_STORAGE = "This browser won't let PathoScan keep a sign-in, so this phone can't back up here. Your runs stay on this phone."

/** Why the code didn't sign in. Only the server's own word makes it wrong; otherwise the same code can go again. */
const TROUBLE: Record<Exclude<SignInTrouble, 'no-storage'>, string> = {
  'wrong-code': 'That code is wrong or has expired.',
  'too-many': 'Too many tries. Wait a minute, then try again.',
  offline: "Couldn't check the code: no signal. Try the same code again when you have some.",
  server: "Couldn't check the code: the server didn't answer. Try the same code again.",
  'not-kept': "This phone couldn't finish signing in, and that code is used up. Send a new code to try again.",
}

/**
 * Email address, then a six-digit code typed on the same screen. The email holds the code and no link: a link
 * opened from Mail on an iPhone would sign in Safari, not the app on the home screen. Only addresses PathoScan
 * added can sign in, and the screen says the same for any other address. A phone signs in only as its own account
 * (sync/account.ts whose), and once the screen knows that account's address it names it: switching comes in phase 2.
 *
 * The screen acts only on itself after anything it waits for: what comes back goes into its state, and leaving for
 * Runs once signed in follows from that state in an effect. React runs neither for a screen that is gone, so a
 * sign-in that ends after the grower left changes nothing they moved on to (it still signs in). The form shows at
 * once, whatever storage does.
 */
export function SignIn() {
  // What the phone holds of its account, once storage answers: the address it is set up for; that it holds more than
  // one account's; or that storage didn't answer, so signing in can't finish either.
  const [phone, setPhone] = useState<{ email?: string; mixed?: true; unreadable?: true }>({})
  const [keeps, setKeeps] = useState(keepsSignIn)
  useEffect(() => {
    const lookup = whose()
    // Storage that never answers says so too, once the limit is up; its answer still shows if it comes.
    whenLate(lookup, () => setPhone({ unreadable: true }))
    lookup.then(
      (phone) => setPhone(phone === MIXED ? { mixed: true } : { email: phone?.email }),
      () => setPhone({ unreadable: true }),
    )
  }, [])
  // The email field shows the phone's address until the grower first touches the field, and from then on only what
  // they type: their first focus keeps what is shown, so an address that arrives later never lands in their typing.
  const [email, setEmail] = useState<string>()
  const shown = email ?? phone.email ?? ''
  const [code, setCode] = useState('')
  // The address the last code went to. The code step shows only while the address typed is still that one, so a
  // code sent before the grower changed the address never asks for a code for the new one.
  const [sentTo, setSentTo] = useState<string | null>(null)
  const address = shown.trim()
  const sent = sentTo !== null && sentTo === address
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [refused, setRefused] = useState<string | null>(null)
  const [signedIn, setSignedIn] = useState(false)
  useEffect(() => {
    if (signedIn) location.replace('#/')
  }, [signedIn])

  /** Sends a code to the address, or checks the code typed: the first step, a new code, or the second step. */
  const go = async (step: 'send' | 'verify') => {
    if (busy) return
    setBusy(true)
    setError(undefined)
    setRefused(null)
    try {
      if (step === 'send') {
        await sendCode(address)
        setSentTo(address)
        setCode('')
      } else {
        const no = await verifyCode(address, code.trim())
        if (!no) setSignedIn(true)
        else {
          setRefused(no)
          setSentTo(null)
          setCode('')
        }
      }
    } catch (e) {
      if (step === 'send')
        setError(
          !navigator.onLine
            ? 'No signal. Try again when you have some.'
            : (e as { status?: number }).status === 429
              ? 'Too many tries. Wait a minute, then try again.'
              : "Couldn't send a code. Try again.",
        )
      else {
        const trouble = signInTrouble(e)
        if (trouble === 'no-storage') setKeeps(false)
        else setError(TROUBLE[trouble])
        if (trouble === 'not-kept') (setSentTo(null), setCode(''))
      }
    }
    setBusy(false)
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    void go(sent ? 'verify' : 'send')
  }

  return (
    <form className="screen signin" onSubmit={submit}>
      <header className="bar">
        <a className="back" href="#/">
          ‹ Runs
        </a>
      </header>
      <main className="body">
        <h1>Back up runs</h1>
        {testServer ? (
          <p>
            This is a test build. It backs up to a test server on the computer it was built on, not to PathoScan, and the sign-in code goes
            to that server's test inbox. Each run you read once signed in sends its photo, results, field name, notes and location (if you
            added one) there. Runs read before you sign in stay on this phone only. Signed out, nothing leaves this phone.
          </p>
        ) : (
          <p>
            Sign in to back up your runs. Each run you read once signed in will be sent to PathoScan with its photo, results, field name, notes
            and location (if you added one), and stored in Canada. PathoScan staff can see them. To send your sign-in code, your email address
            goes to an email service in the US. Runs read before you sign in stay on this phone only. Signed out, nothing leaves this phone.
          </p>
        )}
        {phone.email && <p>This phone is set up for {phone.email}. In this version only that account can sign in on it.</p>}
        {phone.mixed && <p className="alert">{MIXED_PHONE}</p>}
        {!keeps && <p className="alert">{NO_STORAGE}</p>}
        {phone.unreadable && <p className="alert">This phone's storage isn't answering, so signing in can't finish. Close PathoScan in other tabs, then open this screen again.</p>}
        <label className="input">
          <span>Email</span>
          <input type="email" value={shown} onFocus={() => setEmail(shown)} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
        </label>
        {sent && (
          <>
            <p className="note">If this address is on PathoScan's list, a code is on its way.</p>
            <label className="input">
              <span>Code</span>
              <input value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required />
            </label>
          </>
        )}
        {refused && <p className="alert">{refused}</p>}
        {error && <p className="alert">{error}</p>}
      </main>
      <footer className="actions">
        {sent && (
          // A code that expired or never came: a new one, without starting over.
          <button type="button" className="btn ghost" disabled={busy || !keeps} onClick={() => void go('send')}>
            Send a new code
          </button>
        )}
        <button className="btn" disabled={busy || !keeps || !address || (sent && code.trim().length !== 6)}>
          {sent ? 'Sign in and back up' : 'Send code'}
        </button>
      </footer>
    </form>
  )
}

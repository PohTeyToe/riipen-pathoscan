// The Backend on Supabase: Postgres rows under row rules, photos in the private `photos` bucket, and sign-in by
// a six-digit code. The rules that keep producers apart are on the server (supabase/migrations), not here.

import { createClient, isAuthRetryableFetchError } from '@supabase/supabase-js'
import type { StoredRun } from '../run'
import { SESSION_KEY, type Account } from './account'
import { NotKept, NotUploaded, WrongCode, type Backend, type Row } from './backend'

interface RowOut {
  id: string
  version: number
  deleted_at: string | null
}
const row = (r: RowOut): Row => ({ id: r.id, version: r.version, deletedAt: r.deleted_at })

export function supabaseBackend(url: string, key: string): Backend {
  const db = createClient(url, key, { auth: { storageKey: SESSION_KEY, persistSession: true, autoRefreshToken: true, detectSessionInUrl: false } })
  const runs = () => db.from('runs')
  const photos = () => db.storage.from('photos')

  /** `<owner>/<run id>/<photo id>.jpg`: the storage rules check each part, the owner against the session. */
  const path = (owner: Account, runId: string, photoId: string) => `${owner.id}/${runId}/${photoId}.jpg`

  return {
    async sendCode(email) {
      // An address not on the list gets the same answer as one on it; only no signal or too many tries fail.
      const { error } = await db.auth.signInWithOtp({ email, options: { shouldCreateUser: false } })
      if (error && (isAuthRetryableFetchError(error) || error.status === 429)) throw error
    },
    async verifyCode(email, code, accept) {
      // Checked on a client that keeps the session in memory only, so no tab can use it before `accept` says yes.
      const trial = createClient(url, key, { auth: { storageKey: `${SESSION_KEY}-trial`, persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } })
      const { data, error } = await trial.auth.verifyOtp({ email, token: code, type: 'email' })
      // The server's own word for a wrong or expired code. Anything else (no signal, a server failure) is not one.
      if (error?.code === 'otp_expired') throw new WrongCode(error.message)
      if (error) throw error
      const session = data.session!
      const signedIn = { id: session.user.id, email: session.user.email ?? email }
      const drop = () => trial.auth.signOut({ scope: 'local' }).catch(() => {})
      try {
        if (!(await accept(signedIn))) {
          await drop()
          return 'refused'
        }
        const kept = await db.auth.setSession(session)
        if (kept.error) throw kept.error
        return signedIn
      } catch (e) {
        await drop()
        throw new NotKept(String(e), { cause: e })
      }
    },
    // Each call names the account: the row rules refuse an insert or a photo whose owner isn't the session's, and
    // the filter on owner makes a read or an update under another account's session find nothing.
    async pushRun(account, doc: StoredRun, baseVersion) {
      if (baseVersion === null) {
        const { data, error } = await runs().insert({ id: doc.id, doc, owner: account.id }).select('version').single()
        if (error?.code === '23505') return 'conflict' // the id is taken, by our own lost insert or a deleted row
        if (error) throw error
        return { version: data.version }
      }
      const { data, error } = await runs().update({ doc }).eq('id', doc.id).eq('owner', account.id).eq('version', baseVersion).is('deleted_at', null).select('version')
      if (error) throw error
      return data.length ? { version: data[0].version } : 'conflict'
    },
    async uploadPhoto(account, runId, photoId, jpeg) {
      const { error } = await photos().upload(path(account, runId, photoId), jpeg, { contentType: 'image/jpeg', upsert: false })
      if (!error) return 'stored'
      if ('statusCode' in error && error.statusCode === '409') return 'exists'
      throw error
    },
    async listRuns(account) {
      const { data, error } = await runs().select('id, version, deleted_at').eq('owner', account.id)
      if (error) throw error
      return data.map(row)
    },
    async getRuns(account, ids) {
      const { data, error } = await runs().select('id, version, deleted_at, doc').eq('owner', account.id).in('id', ids)
      if (error) throw error
      return data.map((r: RowOut & { doc: StoredRun | null }) => ({ ...row(r), doc: r.doc }))
    },
    async getPhoto(account, runId, photoId) {
      const { data, error } = await photos().download(path(account, runId, photoId))
      // Storage answers a photo it doesn't have, or one the rules hide, with 400 and its own code 404.
      if (error && 'statusCode' in error && error.statusCode === '404') throw new NotUploaded(error.message)
      if (error) throw error
      return data
    },
  }
}

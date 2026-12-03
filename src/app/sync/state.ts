// How far a run is backed up, worked out from the run itself each time: its `backup` (run.ts) says what the server
// confirmed holding, and the run says what it holds now. Nothing beside the run records it, so nothing can say a
// run is backed up that the server doesn't hold.

import type { Run, StoredRun } from '../run'
import { photoId } from './backend'

/** The document as the server keeps it: the run without what only this phone knows. */
export function docOf(run: StoredRun): StoredRun {
  const { backup: _, ...doc } = run
  return doc as StoredRun
}

/** JSON with its keys sorted: the server's jsonb keeps the values but not the order of the keys. */
const canonical = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(canonical)
    : value && typeof value === 'object'
      ? Object.fromEntries(Object.keys(value).sort().map((k) => [k, canonical((value as Record<string, unknown>)[k])]))
      : value

/**
 * A fingerprint of a document, SHA-256 of its JSON. Any change to the run changes it, made by this build or any
 * other, so a change can't be missed for lack of a counter that some build didn't move on.
 */
export async function fingerprint(doc: StoredRun): Promise<string> {
  const json = JSON.stringify(canonical(JSON.parse(JSON.stringify(docOf(doc)))))
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(json))
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('')
}

/**
 * Where a run stands. 'backed-up': the server confirmed holding this document and, read here, this photo; pulled
 * from another phone, it is still the server's copy and its photo is here too. 'waiting': read here while signed
 * in, with a change or a photo the server hasn't confirmed. 'phone-only': read here but not backed up (read while
 * not signed in, or in a build without sync, or the run of another account), so never sent in this version.
 * 'changed-here': from another phone, and changed on this one since (by a build without sync, say), so it is this
 * phone's copy now: never sent in this version, and no later pull replaces it. 'no-photo': from another phone,
 * unchanged, its photo not here yet. Null: a run still in the guide that never joined.
 */
export type State = 'backed-up' | 'waiting' | 'phone-only' | 'changed-here' | 'no-photo' | null

/** `photos`: the keys of the photos on this phone (store.ts photoKeys). `owner`: the account the phone is bound to. */
export async function stateOf(run: Run, photos: Set<string>, owner: string | undefined): Promise<State> {
  const b = run.backup
  if (!b || b.owner !== owner) return run.read ? 'phone-only' : null
  const same = b.doc === (await fingerprint(run))
  if (b.pulled) return !same ? 'changed-here' : !run.photoKey || photos.has(run.photoKey) ? 'backed-up' : 'no-photo'
  return same && (!run.photoKey || b.photo === photoId(run.photoKey)) ? 'backed-up' : 'waiting'
}

/** A run pulled from another phone and unchanged here: the server's copy, which opens read only and a pull may replace. */
export const serverCopy = async (run: StoredRun) => !!run.backup?.pulled && run.backup.doc === (await fingerprint(run))

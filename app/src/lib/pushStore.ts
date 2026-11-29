/** One shared answer to "are notifications on, on this device?" — the home
 *  card, the sheet after a booking and the account tab all read it, so turning
 *  them on in one place updates the others. Re-checked every time the app
 *  comes back to the front. */
import { useEffect, useSyncExternalStore } from 'react'
import { api } from './api'
import { canOpenSettings, currentPush, enablePush, getPushState, markRegistered, savedLately, type PushState } from './push'

export type PushView = { state: PushState | 'loading'; busy: boolean }
type Lang = 'he' | 'ar'

let view: PushView = { state: 'loading', busy: false }
let lang: Lang = 'he'
let started = false
/** who is signed in on this device (null = nobody) */
let who: string | null = null
let keeping = false
let asked = 0
const subs = new Set<() => void>()
const set = (patch: Partial<PushView>) => {
  view = { ...view, ...patch }
  subs.forEach((f) => f())
}

/** The current answer, outside React (e.g. right after a booking). */
export const pushNow = (): PushView => view

export async function refreshPush(): Promise<PushState> {
  const mine = ++asked
  const s = await getPushState().catch(() => 'unsupported' as PushState)
  // an older answer that arrives late must not undo a newer one
  if (mine === asked) set({ state: s })
  return s
}

/** Asks the phone for permission, registers this device and saves it.
 *  'refused' = the person said no (or the phone cannot); 'network' = the
 *  device is registered but saving it failed. */
export async function turnOnPush(l: Lang): Promise<'on' | 'refused' | 'network'> {
  if (view.busy) return 'refused'
  set({ busy: true })
  const sub = await enablePush().catch(() => null)
  if (!sub) {
    set({ busy: false })
    await refreshPush()
    return 'refused'
  }
  const ok = await api.savePushSubscription(sub, l).catch(() => false)
  if (!ok) {
    set({ busy: false })
    // not "on": the server does not have this device, so the card stays
    await refreshPush()
    return 'network'
  }
  markRegistered(sub.endpoint, who ?? '')
  set({ busy: false, state: 'on' })
  return 'on'
}

/** v1.12 — a phone that allows notifications tells the server its address
 *  again whenever the app opens or comes back to the front, for whoever is
 *  signed in, without asking the person anything. Until now it was told once,
 *  at the "turn on" tap; whatever went wrong after that (signed out and in, a
 *  new phone, a save that failed, an address Apple retired and the server
 *  dropped) left the app showing "on" and the person without reminders. An
 *  address that did not change is told again only after a few hours. */
export async function keepPushRegistered(): Promise<void> {
  const user = who
  if (!user || keeping || view.busy) return
  keeping = true
  try {
    const sub = await currentPush().catch(() => null)
    if (!sub || who !== user || savedLately(sub.endpoint, user)) return
    const ok = await api.savePushSubscription(sub, lang).catch(() => false)
    if (!ok || who !== user) return
    markRegistered(sub.endpoint, user)
    await refreshPush()
  } finally {
    keeping = false
  }
}

async function onResume() {
  const was = view.state
  const now = await refreshPush()
  // Back from the phone's Settings with notifications switched on there:
  // finish the registration, the person should not have to tap again.
  if (was === 'denied' && now === 'off' && canOpenSettings()) turnOnPush(lang)
  else keepPushRegistered()
}

function start() {
  if (started) return
  started = true
  refreshPush()
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') onResume()
  })
}

const subscribe = (f: () => void) => {
  subs.add(f)
  return () => subs.delete(f)
}

/** `user`: the screen that knows who is signed in passes their id (null =
 *  nobody); the cards, which do not know, leave it out. */
export function usePush(l: Lang, user?: string | null): PushView {
  useEffect(() => {
    lang = l
    start()
  }, [l])
  useEffect(() => {
    if (user === undefined) return
    who = user
    if (user) keepPushRegistered()
  }, [user])
  return useSyncExternalStore(subscribe, pushNow)
}

/** Push registration — Web Push (VAPID) in a browser / installed PWA, native
 *  APNs / FCM tokens inside the Capacitor app. Callers never see which. */
import { Capacitor } from '@capacitor/core'
import { PushNotifications } from '@capacitor/push-notifications'
import type { PushSub } from './types'

const VAPID_PUBLIC_KEY = import.meta.env.VITE_VAPID_PUBLIC_KEY as string | undefined
const NATIVE_KEY = 'push_endpoint'
/** which address the studio's server was last told, for whom and when */
const SAVED_KEY = 'push_saved'
/** an unchanged address is told to the server again after this long */
const RESAVE_MS = 6 * 3600_000

export const isNative = Capacitor.isNativePlatform()
/** 'unconfigured' = web build without VITE_VAPID_PUBLIC_KEY: nothing to offer */
export type PushState = 'unconfigured' | 'unsupported' | 'denied' | 'off' | 'on'

/** Dev server only: preview the states that otherwise need a real iPhone, e.g.
 *  in the console: window.__pushFake = { state: 'denied', ios: true }.
 *  import.meta.env.DEV is false in a production build, so none of it ships. */
/** allowed = the phone's own switch for this app is on (nothing has to be
 *  asked); endpoint = the address the phone gives out right now. */
type Fake = { state: PushState; ios?: boolean; grant?: boolean; allowed?: boolean; endpoint?: string }
const fake = (): Fake | null =>
  import.meta.env.DEV ? ((window as unknown as { __pushFake?: Fake }).__pushFake ?? null) : null

/** Can this device jump to its own notification settings? The iPhone app only. */
export function canOpenSettings(): boolean {
  const f = fake()
  if (f) return !!f.ios
  return isNative && Capacitor.getPlatform() === 'ios'
}

/** iPhone app: opens this app's page in the phone's Settings, where
 *  Notifications is. Once someone tapped "Don't Allow", iOS never asks again —
 *  this is the only way back. No plugin: Capacitor hands every address that is
 *  not the app's own to iOS (WebViewDelegationHandler → UIApplication.open),
 *  and `app-settings:` is iOS's own address for that page. */
export function openNotificationSettings(): void {
  if (fake()) {
    console.info('[push] dev preview: would open app-settings:')
    return
  }
  if (canOpenSettings()) window.location.href = 'app-settings:'
}

export function pushSupported(): boolean {
  if (isNative) return true
  return !!VAPID_PUBLIC_KEY && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
}

export async function registerSW(): Promise<ServiceWorkerRegistration | null> {
  // no service workers inside the native shell (capacitor:// scheme)
  if (isNative || !('serviceWorker' in navigator)) return null
  try {
    return await navigator.serviceWorker.register('/sw.js')
  } catch {
    return null
  }
}

/** Native only: tapping a notification opens the screen it points at. */
export function initNativePush(): void {
  if (!isNative) return
  PushNotifications.addListener('pushNotificationActionPerformed', (action) => {
    const url = (action.notification.data as { url?: string } | undefined)?.url
    if (typeof url === 'string' && url.includes('#')) window.location.hash = url.slice(url.indexOf('#'))
  })
}

export async function getPushState(): Promise<PushState> {
  const f = fake()
  if (f) return f.state
  if (isNative) {
    const p = await PushNotifications.checkPermissions()
    if (p.receive === 'denied') return 'denied'
    // "on" needs both: the phone allows it now, and the server was told
    return p.receive === 'granted' && localStorage.getItem(NATIVE_KEY) ? 'on' : 'off'
  }
  if (!VAPID_PUBLIC_KEY) return 'unconfigured'
  if (!pushSupported()) return 'unsupported'
  if (Notification.permission === 'denied') return 'denied'
  const reg = await navigator.serviceWorker.getRegistration()
  const sub = reg ? await reg.pushManager.getSubscription() : null
  return sub ? 'on' : 'off'
}

function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4)
  const b64 = (base64 + padding).replace(/-/g, '+').replace(/_/g, '/')
  const raw = atob(b64)
  const arr = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i)
  return arr
}

const fakeSub = (f: Fake): PushSub => ({ endpoint: f.endpoint ?? 'apns:dev-preview', kind: 'apns', p256dh: null, auth: null })

/** Native, permission already given: the address Apple / Google gives this
 *  phone right now. It can differ from last time (a new phone restored from a
 *  backup, the app installed again). */
async function nativeSub(): Promise<PushSub | null> {
  await PushNotifications.removeAllListeners()
  initNativePush()
  const token = await new Promise<string | null>((resolve) => {
    const timer = window.setTimeout(() => resolve(null), 15000)
    PushNotifications.addListener('registration', (t) => {
      window.clearTimeout(timer)
      resolve(t.value)
    })
    PushNotifications.addListener('registrationError', () => {
      window.clearTimeout(timer)
      resolve(null)
    })
    PushNotifications.register()
  })
  if (!token) return null
  const kind = Capacitor.getPlatform() === 'ios' ? 'apns' : 'fcm'
  return { endpoint: `${kind}:${token}`, kind, p256dh: null, auth: null }
}

/** Browser, permission already given: this browser's subscription, made again
 *  if the browser dropped it. */
async function webSub(): Promise<PushSub | null> {
  const reg = (await navigator.serviceWorker.getRegistration()) ?? (await registerSW())
  if (!reg) return null
  const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY!) as BufferSource,
  }))
  const j = sub.toJSON() as { endpoint?: string; keys?: { p256dh: string; auth: string } }
  if (!j.endpoint || !j.keys) return null
  return { endpoint: j.endpoint, kind: 'web', p256dh: j.keys.p256dh, auth: j.keys.auth }
}

/** Asks permission and registers. Returns null if refused/unsupported. The
 *  caller saves the result on the server and then calls markRegistered: the
 *  device counts as "on" only once the server has it. */
export async function enablePush(): Promise<PushSub | null> {
  const f = fake()
  if (f) {
    if (!f.grant) {
      f.state = 'denied'
      return null
    }
    // allowed now; "on" comes with markRegistered, once the server has it
    f.allowed = true
    return fakeSub(f)
  }
  if (isNative) {
    const perm = await PushNotifications.requestPermissions()
    if (perm.receive !== 'granted') return null
    return nativeSub()
  }
  if (!pushSupported()) return null
  const permission = await Notification.requestPermission()
  if (permission !== 'granted') return null
  return webSub()
}

/** v1.12 — this device's address as it is right now, WITHOUT asking anything:
 *  only when the phone already allows notifications, otherwise null. The app
 *  calls it every time it opens, because the address was told to the server
 *  once, on the day of the "turn on" tap, and never again: after a sign-out and
 *  sign-in, a new phone, a failed save or an address Apple retired, the app
 *  went on showing "on" while the server had nothing to send to. */
export async function currentPush(): Promise<PushSub | null> {
  const f = fake()
  if (f) return f.allowed ? fakeSub(f) : null
  if (isNative) {
    const p = await PushNotifications.checkPermissions()
    return p.receive === 'granted' ? nativeSub() : null
  }
  if (!pushSupported() || Notification.permission !== 'granted') return null
  return webSub()
}

/** The server has this address, for this person: remember it. */
export function markRegistered(endpoint: string, userId: string): void {
  const f = fake()
  if (f) f.state = 'on'
  try {
    if (isNative) localStorage.setItem(NATIVE_KEY, endpoint)
    localStorage.setItem(SAVED_KEY, JSON.stringify({ e: endpoint, u: userId, at: Date.now() }))
  } catch { /* a full or closed storage: the next opening tells the server again */ }
}

/** Was exactly this address told to the server for this person a short while ago? */
export function savedLately(endpoint: string, userId: string): boolean {
  try {
    const s = JSON.parse(localStorage.getItem(SAVED_KEY) || 'null') as { e?: string; u?: string; at?: number } | null
    return !!s && s.e === endpoint && s.u === userId && Date.now() - Number(s.at) < RESAVE_MS
  } catch {
    return false
  }
}

/** This device's registration key, for removal on sign-out. */
export async function currentEndpoint(): Promise<string | null> {
  if (isNative) return localStorage.getItem(NATIVE_KEY)
  if (!pushSupported()) return null
  const reg = await navigator.serviceWorker.getRegistration()
  const sub = reg ? await reg.pushManager.getSubscription() : null
  return sub?.endpoint ?? null
}

/** Sign-out: this device no longer belongs to that account (the server row is
 *  deleted by the caller). The next person to sign in is registered afresh. */
export function forgetNativeEndpoint(): void {
  const f = fake()
  if (f && f.state === 'on') f.state = 'off'
  localStorage.removeItem(NATIVE_KEY)
  localStorage.removeItem(SAVED_KEY)
}

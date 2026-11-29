// Getting notifications switched on (v1.9): the question right after a
// booking, the way back through the phone's Settings for somebody who refused,
// and the bells in the admin's client list. What the phone answers is faked
// (window.__pushFake, dev server only) — the real prompt needs a real iPhone.
import { test } from 'node:test'
import { demo, chromeMissing, sleep } from './demo.mjs'
import { checks } from '../lib/checks.mjs'

const T = { home: 'الرئيسية', sched: 'الجدول', book: 'تسجيل', ask: 'تذكير قبل الحصة؟', yes: 'تفعيل الإشعارات', no: 'غير موافق', settings: 'فتح الإعدادات',
  off: 'الإشعارات مطفية', card: 'إشعارات على الهاتف', on: 'مفعّل ✓', booked: 'تسجّلتوا بالحصة!' }

test('client: asked after a booking, and the way back after refusing', { skip: chromeMissing() ?? false }, async () => {
  const { ok, finish } = checks()
  const d = await demo()
  // book the first bookable class of the last open day, through the real screens
  const bookOne = async () => {
    await d.nav(T.sched)
    await d.js(`const days = [...document.querySelectorAll('button')].filter((b) => /[0-9]/.test(b.innerText) && b.innerText.includes('chevron_left') && !b.innerText.includes(':')); days[days.length - 1].click()`); await sleep(600)
    const n = await d.js(`const b = ${d.btn(T.book)}.filter((x) => x.innerText.trim() === ${JSON.stringify(T.book)}); if (!b.length) return 0; b[0].click(); return b.length`)
    await sleep(900)
    return n
  }
  try {
    // --- A. notifications off, the person says yes
    await d.open('#/', { lang: 'ar', health: true, pushFake: { state: 'off', ios: true, grant: true } })
    let t = await d.text()
    ok('A the notifications card is the first thing on the home screen', t.includes(T.card) && await d.count('تفعيل') >= 1, t.slice(0, 300))
    ok('A a class could be booked', await bookOne() >= 1)
    t = await d.text()
    ok('A after the booking a sheet says "booked" and asks about a reminder', t.includes(T.ask) && t.includes(T.booked) && await d.count(T.yes) === 1, t.slice(-300))
    ok('A the decline button reads «غير موافق»', await d.count(T.no) === 1 && !t.includes('مش هلّق'))
    ok('A nothing lies on top of the main button', await d.js(`const b = ${d.btn(T.yes)}[0], r = b.getBoundingClientRect(); const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return el === b || b.contains(el)`))
    await d.shot('notifications-1-ask.png')
    await d.click(T.yes, { wait: 900 })
    t = await d.text()
    ok('A yes: the sheet closes and the app says notifications are on', !t.includes(T.ask) && t.includes(T.on), t.slice(-200))
    await d.nav(T.home)
    ok('A the home card is gone once they are on', !(await d.text()).includes(T.card))
    await bookOne()
    ok('A the next booking does not ask again', !(await d.text()).includes(T.ask))

    // --- B. the person refuses, then switches them on in the phone's Settings
    await d.open('#/', { lang: 'ar', health: true, pushFake: { state: 'off', ios: true, grant: false } })
    await bookOne(); await d.click(T.yes, { wait: 900 })
    t = await d.text()
    ok('B refused: the sheet stays and shows the way through Settings, with the steps', t.includes(T.off) && await d.count(T.settings) >= 1 && t.includes('السماح بالإشعارات'), t.slice(-400))
    await d.shot('notifications-2-refused.png')
    await d.click(T.settings, { last: true, wait: 300 })
    ok('B the Settings button does not navigate the app away', (await d.js(`return location.href`)).startsWith(d.site))
    await d.click(T.no, { wait: 400 }); await d.nav(T.home)
    t = await d.text()
    ok('B the home card now offers "open Settings" instead of "turn on"', t.includes(T.card) && t.includes('مطفية للتطبيق') && await d.count(T.settings) === 1, t.slice(0, 300))
    await bookOne()
    ok('B a second booking the same day does not ask again', await d.count(T.no) === 0)
    await d.nav(T.home)
    await d.awayAndBack()
    ok('B leaving and coming back with nothing changed: still off, the card stays', (await d.text()).includes(T.card) && await d.count(T.settings) === 1)
    // in the phone's Settings she switches notifications on, then returns to the app
    await d.awayAndBack(`window.__pushFake.state = 'off'; window.__pushFake.grant = true`)
    ok('B back from Settings: registered without another tap, the card is gone', !(await d.text()).includes(T.card))

    // --- C. "not agreeing", then the next day
    await d.open('#/', { lang: 'ar', health: true, pushFake: { state: 'off', ios: true, grant: true } })
    await bookOne(); await d.click(T.no, { wait: 400 }); await bookOne()
    ok('C declined: the next booking the same day does not ask', !(await d.text()).includes(T.ask))
    await d.js(`localStorage.setItem('push_ask_at', String(Date.now() - 21 * 3600000))`)
    await bookOne()
    ok('C a day later it asks again', (await d.text()).includes(T.ask))

    // --- D. a plain browser without push: booking still works, nothing is asked
    await d.open('#/', { lang: 'ar', health: true })
    await bookOne(); t = await d.text()
    ok('D without push support: booked, and no question', t.includes(T.booked) && !t.includes(T.ask), t.slice(-200))
    ok('no script errors', d.errors.length === 0, d.errors.join(' | '))
  } finally { d.stop() }
  finish()
})

// v1.12. Two clients had notifications "on" in the app and got no reminder:
// the app told the server a phone's address once, at the "turn on" tap, and
// never again. A phone that allows notifications now tells it at every
// opening. The phone is faked here too: `allowed` = its own switch for the app
// is on, `endpoint` = the address it gives out right now.
test('a phone that allows notifications tells the server its address at every opening', { skip: chromeMissing() ?? false }, async () => {
  const { ok, finish } = checks()
  const d = await demo()
  const told = () => d.js(`const m = await import('/src/lib/demo.ts'); return [...m.demoPushSaves]`)
  const marker = () => d.js(`return JSON.parse(localStorage.getItem('push_saved') || 'null')`)
  const signIn = async () => { await d.js(`const m = await import('/src/lib/api.ts'); const P = '+972503337328'; await m.api.sendOtp(P); await m.api.verifyOtp(P, '123456')`); await sleep(1200) }
  try {
    // --- A. the app shows "on", the server does not have the phone
    await d.open('#/', { lang: 'ar', health: true, pushFake: { state: 'on', ios: true, allowed: true, endpoint: 'apns:AAA' } })
    let s = await told()
    ok('A opening the app tells the server this phone, once, without a tap', s.length === 1 && s[0] === 'apns:AAA', JSON.stringify(s))
    ok('A and nothing is asked of the person', !(await d.text()).includes(T.card) && !(await d.text()).includes(T.ask))
    await d.awayAndBack()
    ok('A back a moment later with the same address: not told again', (await told()).length === 1, JSON.stringify(await told()))

    // --- B. the phone's address changed (a new iPhone restored from a backup, the app installed again)
    await d.awayAndBack(`window.__pushFake.endpoint = 'apns:BBB'`)
    s = await told()
    ok('B a new address is told at once', s.length === 2 && s[1] === 'apns:BBB', JSON.stringify(s))

    // --- C. the same address, hours later (the server may have dropped it in between)
    await d.js(`const m = JSON.parse(localStorage.getItem('push_saved')); m.at -= 7 * 3600000; localStorage.setItem('push_saved', JSON.stringify(m))`)
    await d.awayAndBack()
    s = await told()
    ok('C after some hours the same address is told again', s.length === 3 && s[2] === 'apns:BBB', JSON.stringify(s))

    // --- D. the server cannot be reached: tried again by itself at the next opening
    await d.js(`const m = await import('/src/lib/api.ts'); window.__realSave = m.api.savePushSubscription; m.api.savePushSubscription = async () => false`)
    await d.awayAndBack(`window.__pushFake.endpoint = 'apns:CCC'`)
    let m = await marker()
    ok('D a save that failed is not remembered as done', m && m.e === 'apns:BBB', JSON.stringify(m))
    await d.js(`const m = await import('/src/lib/api.ts'); m.api.savePushSubscription = window.__realSave`)
    await d.awayAndBack()
    s = await told(); m = await marker()
    ok('D the next opening tells the server, and now remembers', s[s.length - 1] === 'apns:CCC' && m.e === 'apns:CCC', JSON.stringify({ s, m }))

    // --- E. signed out, then in again on the same phone
    await d.nav('الحساب'); await d.click('تسجيل الخروج', { wait: 900 })
    const before = (await told()).length
    ok('E sign-out forgets the phone', (await marker()) === null, JSON.stringify(await marker()))
    await d.awayAndBack()
    ok('E signed out: nobody to register the phone for, nothing is told', (await told()).length === before, JSON.stringify(await told()))
    await signIn()
    s = await told()
    ok('E signing in again registers the phone by itself', s.length === before + 1 && s[s.length - 1] === 'apns:CCC', JSON.stringify(s))
    await d.nav(T.home)
    ok('E and the home screen has no "turn on" card to miss', !(await d.text()).includes(T.card))

    // --- F. a phone that does not allow notifications: nothing is told; and "turn on" counts only once the server has it
    await d.open('#/', { lang: 'ar', health: true, pushFake: { state: 'off', ios: true, grant: true } })
    ok('F not allowed: nothing is told, the card is there', (await told()).length === 0 && (await d.text()).includes(T.card), JSON.stringify(await told()))
    await d.js(`const m = await import('/src/lib/api.ts'); window.__realSave = m.api.savePushSubscription; m.api.savePushSubscription = async () => false`)
    await d.click('تفعيل', { wait: 900 })
    ok('F the person says yes but the save fails: the card stays, the app does not say "on"', (await d.text()).includes(T.card) && (await marker()) === null, (await d.text()).slice(0, 300))
    await d.js(`const m = await import('/src/lib/api.ts'); m.api.savePushSubscription = window.__realSave`)
    await d.awayAndBack()
    s = await told()
    ok('F at the next opening it is registered without another tap', s.length === 1 && s[0] === 'apns:dev-preview' && !(await d.text()).includes(T.card), JSON.stringify(s))
    ok('no script errors', d.errors.length === 0, d.errors.join(' | '))
  } finally { d.stop() }
  finish()
})

test('admin: a bell per client, a count and a filter', { skip: chromeMissing() ?? false }, async () => {
  const { ok, finish } = checks()
  const d = await demo()
  try {
    await d.open('#/admin', { lang: 'ar' })
    await d.nav('الاشتراكات')
    const t = await d.text()
    ok('the count line', /الإشعارات مفعّلة عند [0-9]+ من [0-9]+/.test(t), t.slice(0, 400))
    const bells = await d.js(`return { on: document.querySelectorAll('[aria-label="الإشعارات مفعّلة"]').length, off: document.querySelectorAll('[aria-label="الإشعارات مطفية"]').length }`)
    ok('a bell for each of the 8 clients, none for the admin herself', bells.on + bells.off === 8 && bells.off >= 1, JSON.stringify(bells))
    await d.shot('notifications-3-admin-bells.png')
    await d.click('بدون إشعارات', { wait: 400 })
    const after = await d.js(`return { on: document.querySelectorAll('[aria-label="الإشعارات مفعّلة"]').length, off: document.querySelectorAll('[aria-label="الإشعارات مطفية"]').length, all: ${d.btn('كل المتدربات')}.length }`)
    ok('the filter shows only clients with notifications off, and can be undone', after.on === 0 && after.off === bells.off && after.all === 1, JSON.stringify(after))
    ok('no script errors', d.errors.length === 0, d.errors.join(' | '))
  } finally { d.stop() }
  finish()
})

import { useEffect, useState } from 'react'
import { loadMailBody } from './mailPrefetch'
import type { MailAlert, MailBody } from './mailAlerts'

// The sign-in code in an email ("482913"), for its Copy line (MailCodeLine.tsx). Better none than a
// wrong one: the email must talk about signing in or checking who you are, and the code must
// stand right by a word like "code". Read on this device only, never saved.

// What the email is about (French and English)
const ABOUT = /verif|vérif|authenti|sign(?:ing)?[\s-]?in|log(?:ging)?[\s-]?in|log(?:ging)? on|connexion|connecter|identifi|security|sécurité|confirm|passcode|one[\s-]time|usage unique|\botp\b|\b2fa\b|steam guard|two[\s-](?:factor|step)|deux (?:facteurs|étapes)/i
// The word right by the code; a "promo code" or a "code postal" isn't one
const WORD = /(?<![\p{L}\d])(?:codes?|passcodes?|otp|pin)(?![\p{L}\d])/giu
const OTHER_BEFORE = /(?:promo\w*|discount|coupon|gift|voucher|referral|invit\w*|zip|postal|post|area|country|bar|qr|error|order|product|source|dress|tracking|store|cadeau|réduction|parrainage)[\s-]*$/i
const OTHER_AFTER = /^[\s-]*(?:promo\w*|postal|postaux|cadeau|avantage|réduction|parrainage|barres?|erreur|client|article|produit|source|de (?:réduction|parrainage|suivi|commande|la route)|d[’'](?:erreur|article|invitation|activation))/i
// 482913 · 482 913 · 482-913 · G-482913 · 2FKJ9 (capitals with a digit). Not part of a longer
// number, a price, a date, a time or a reference.
const CODE = /(?<![\p{L}\d#+€$£@/_&=]|\d[.,:]|[\p{L}\d]-)(?:[A-Z]-)?(?:\d{3}[ \u00a0-]\d{3}|\d{4,8}|(?=[A-Z]*\d)[A-Z\d]{5,8})(?![\p{L}\d%€$£@/_=]|[.,:]\d|-[\p{L}\d]|[ \u00a0]?(?:[€$£%]|EUR|USD))/gu
const YEAR = /^(?:19|20)\d\d$/
const MAX_AFTER = 90 // characters from the word to the code after it ("your code to sign in is: …")
const MAX_BEFORE = 40 // from the code to the word after it ("482913 is your code")
const MAX_TEXT = 20_000 // the start of a long email is enough

export function findCode(subject: string, text: string): string | null {
  const all = `${subject}\n${text}`.slice(0, MAX_TEXT).replace(/https?:\/\/\S+/gi, ' ')
  if (!ABOUT.test(all)) return null
  const words = [...all.matchAll(WORD)].filter(({ 0: word, index }) =>
    !OTHER_BEFORE.test(all.slice(Math.max(0, index - 20), index)) && !OTHER_AFTER.test(all.slice(index + word.length, index + word.length + 25)))
  let best: { code: string; distance: number } | null = null
  for (const { 0: code, index } of all.matchAll(CODE)) {
    if (YEAR.test(code)) continue
    for (const { 0: word, index: at } of words) {
      const after = index - (at + word.length)
      const before = at - (index + code.length)
      const distance = after >= 0 && after <= MAX_AFTER ? after : before >= 0 && before <= MAX_BEFORE ? before : null
      if (distance !== null && (!best || distance < best.distance)) best = { code, distance }
    }
  }
  return best && best.code
}

// What Copy puts on the clipboard: "482 913" is typed 482913. Google's "G-" is already on its page.
export const codeToCopy = (code: string) => code.replace(/^[A-Z]-(?=\d)/, '').replace(/[ \u00a0-]/g, '')

// Easier to read: 482913 → 482 913, 48291357 → 4829 1357
export function codeToShow(code: string) {
  const plain = codeToCopy(code)
  if (!/^\d+$/.test(plain) || plain.length < 6) return plain
  const half = Math.ceil(plain.length / 2)
  return `${plain.slice(0, half)}\u00a0${plain.slice(half)}`
}

// An email's words: each piece of text apart, so cells next to each other don't stick together
export function mailText(html: string) {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  doc.querySelectorAll('style, script, title').forEach((el) => el.remove())
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT)
  const pieces: string[] = []
  while (walker.nextNode()) pieces.push(walker.currentNode.nodeValue ?? '')
  return pieces.join(' ').replace(/[^\S\u00a0]+/g, ' ')
}

export const bodyCode = (alert: MailAlert, body: MailBody) => findCode(alert.subject, mailText(body.html))

// The code of a pop-up card: from its first words at once, else from its text, which the pop-up
// downloads anyway (mailPrefetch.ts)
export function useMailCode(alert: MailAlert) {
  const first = findCode(alert.subject, alert.snippet)
  const [found, setFound] = useState<{ key: string; code: string | null } | null>(null)
  useEffect(() => {
    if (first) return
    let gone = false
    loadMailBody(alert).then(
      (body) => !gone && setFound({ key: alert.key, code: bodyCode(alert, body) }),
      () => {}, // not downloaded: no code line
    )
    return () => {
      gone = true
    }
  }, [alert.key, first]) // eslint-disable-line react-hooks/exhaustive-deps
  return first ?? (found?.key === alert.key ? found.code : null)
}

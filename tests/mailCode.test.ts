import { describe, expect, test, vi } from 'vitest'

// The sign-in code found in an email (mailCode.ts): the right one, or none at all
vi.mock('../src/mailPrefetch', () => ({ loadMailBody: () => new Promise(() => {}) }))
const { codeToCopy, codeToShow, findCode } = await import('../src/mailCode')

describe('a sign-in code', () => {
  test.each([
    ['Your Steam account: sign-in', 'Here is the code you need to sign in: 482913. It is valid for 10 minutes.', '482913'],
    ['482913 is your verification code', 'Enter it within 5 minutes.', '482913'],
    ['Google Verification Code', 'Your code is G-750122. Do not share it.', 'G-750122'],
    ['Your Steam account: Access from new computer', 'Login Code 2FKJ9 If this wasn’t you, change your password', '2FKJ9'],
    ['Votre code de vérification', 'Bonjour, votre code est : 482 913. Il expire dans 10 minutes.', '482 913'],
    ['Code de connexion', 'Saisissez ce code pour vous connecter : 4821', '4821'],
    ['Code à usage unique', '39 48 euros. Votre code : 1234-5678 non, 771204', '771204'],
    ['Your one-time passcode', '© 2026 Shop. Your passcode: 90817263', '90817263'],
    ['Sign in to Shop', 'Sent on 12/11/2026 at 14:02. Order 5518822. Your code 330951 expires soon.', '330951'],
    ['Confirm your address', 'Your confirmation code\n\n 118-204 \n', '118-204'],
  ])('%s', (subject, text, code) => expect(findCode(subject, text)).toBe(code))
})

describe('no code', () => {
  test.each([
    ['promo code', 'Log in and use the promo code 20251 or SAVE20 today'],
    ['code promo', 'Connexion à votre compte. Code promo : HIVER25, dès 4500 points'],
    ['zip code', 'Confirm your address: 12 Main St, zip code 94103'],
    ['code postal', 'Confirmez votre adresse : code postal 75011 Paris'],
    ['an order', 'Your order 5518822 is confirmed. Sign in to follow it.'],
    ['a price', 'Confirm with your code. Total: 1500 € or $2300 or 1 200,50 €'],
    ['a year', 'Your code of conduct, 2026 edition. Sign in to read it.'],
    ['a link', 'Your code is behind this link: https://example.com/verify/482913?code=771204'],
    ['too far', `Security code. ${'Some more words here. '.repeat(8)} Reference 5518822`],
    ['not about signing in', 'Your code 482913 for the door of the holiday home'],
    ['a word in capitals', 'Your security code: STEAM GUARD IS ON'],
    ['a phone number', 'Security code? Call +33612345678 or 01 23 45 67 89'],
  ])('%s', (_, text) => expect(findCode('Hello', text)).toBeNull())
})

test('copied without spaces, shown in two halves', () => {
  expect(['482 913', '118-204', 'G-750122', '2FKJ9'].map(codeToCopy)).toEqual(['482913', '118204', '750122', '2FKJ9'])
  expect(['482913', '4821', '90817263', 'G-750122', '2FKJ9'].map(codeToShow)).toEqual(['482\u00a0913', '4821', '9081\u00a07263', '750\u00a0122', '2FKJ9'])
})

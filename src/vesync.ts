import { useSyncExternalStore } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { invoke } from './invoke'
import { md5 } from './md5'
import { VESYNC_SECRET, getSecret, setSecret } from './secrets'

// The air purifier module's link with VeSync (PC and Android apps): sign-in, the purifier, its
// state and commands. VeSync has no public API: these are the requests its app sends, as the
// pyvesync library (github.com/webdjoe/pyvesync) knows them; VeSync may change them. Sent by the
// app's Rust side (vesync.rs: VeSync's servers refuse web pages). The password is only used to
// sign in (sent as MD5, as VeSync's app does), never kept: we keep VeSync's token, encrypted
// (secrets.ts), on this device only. When VeSync stops accepting it, sign in again.

// What VeSync's servers expect from an app, as pyvesync sends them (known to work)
const APP_VERSION = '5.6.60'
const APP_ID = 'eldodkfj'
const CLIENT_TYPE = 'vesyncApp'
const PHONE_BRAND = 'pyvesync'
const PHONE_OS = 'Android'
const LANGUAGE = 'en'
const NON_EU = ['US', 'CA', 'MX', 'JP'] // VeSync's US server; every other country: the EU one

// Supported models, by VeSync's device types. Only the Core 300S for now; its cousins (Core
// 200S/400S/600S) take almost the same requests and would be added here (untested without one).
export interface PurifierModel {
  name: string
  types: string[]
  levels: number[]
  modes: PurifierMode[]
  preferences: AutoPreference[]
}
export type PurifierMode = 'auto' | 'manual' | 'sleep'
export type AutoPreference = 'default' | 'efficient' | 'quiet'
export const MODELS: PurifierModel[] = [
  {
    name: 'Core 300S', // i18n-ok: a product name
    types: ['Core300S', 'LAP-C301S-WJP', 'LAP-C302S-WUSB', 'LAP-C301S-WAAA', 'LAP-C302S-WGC'],
    levels: [1, 2, 3],
    modes: ['auto', 'manual', 'sleep'],
    preferences: ['default', 'efficient', 'quiet'],
  },
]

export interface Purifier {
  cid: string
  configModule: string
  type: string
  name: string // as named in VeSync's app
}

// Kept in VESYNC_SECRET (JSON). token: null once VeSync refused it (sign in again, email kept).
interface Account {
  email: string
  token: string | null
  accountID: string
  countryCode: string
  region: 'US' | 'EU'
  terminalId: string // this install's id for VeSync, made once
  purifier: Purifier | null // the first supported purifier of the account
}

export type VesyncProblem =
  | 'signed-out' // no account, or VeSync no longer accepts the token
  | 'wrong-login' // wrong email or password
  | 'unreachable' // the purifier is unplugged or offline
  | 'offline' // no internet, or VeSync's server didn't answer
  | 'busy' // too many requests, or VeSync's server overloaded: wait a bit
  | 'timeout' // VeSync reached the purifier, but it didn't answer in time: try again
  | 'device-off' // the purifier refused because it's off
  | 'no-purifier' // the account has no supported purifier
  | 'not-app' // the phone's web version or the dev server: needs the PC or Android app
  | 'server' // anything else VeSync answered

export class VesyncError extends Error {
  problem: VesyncProblem
  code: number | null // VeSync's error code, when it answered with one (shown for 'server': unknown codes)
  constructor(problem: VesyncProblem, detail = '', code: number | null = null) {
    super(detail || problem)
    this.problem = problem
    this.code = code
  }
}

// Error codes, as VeSync's app reads them: the exact code, else the code rounded to thousands
// (pyvesync's list, src/pyvesync/utils/errors.py, checked 2026-12-18)
function problemOf(code: number): VesyncProblem {
  if (code === -11260022) return 'server' // another region: handled by signIn
  const base = Math.sign(code) * Math.floor(Math.abs(code) / 1000) * 1000
  if (base === -11001000) return 'signed-out'
  if (base === -11201000 || base === -11202000) return 'wrong-login'
  if ([11, 4041004, -11300027].includes(code) || base === -11300000) return 'unreachable'
  if (base === -16906000 || base === -11003000) return 'busy'
  if (base === -11103000 || base === -11104000) return 'busy' // server busy, server timeout
  if (base === -11302000) return 'timeout'
  if (base === 11005000) return 'device-off'
  return 'server'
}

// ── The account ──

const listeners = new Set<() => void>()

// Read each time (from memory): the secrets are only decrypted once the app has started
function load(): Account | null {
  try {
    return JSON.parse(getSecret(VESYNC_SECRET) ?? 'null') as Account | null
  } catch {
    return null
  }
}

function save(next: Account | null) {
  void setSecret(VESYNC_SECRET, next ? JSON.stringify(next) : null)
  listeners.forEach((listener) => listener())
}

export function subscribeVesync(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
const subscribe = subscribeVesync

// Signed in, with a purifier, in the app: it can be read and controlled
export const vesyncReady = () => isTauri() && !!load()?.token && !!load()?.purifier

// Signed in once, even if VeSync no longer accepts it (false: never, or signed out by the user)
export const hasVesyncAccount = () => !!load()

export interface VesyncAccount {
  email: string
  signedIn: boolean
  purifier: Purifier | null
}
let shown: VesyncAccount | null = null
function snapshot(): VesyncAccount | null {
  const account = load()
  const next = account && { email: account.email, signedIn: !!account.token, purifier: account.purifier }
  if (JSON.stringify(next) !== JSON.stringify(shown)) shown = next
  return shown
}
// The account as Settings shows it: null = never signed in
export const useVesyncAccount = () => useSyncExternalStore(subscribe, snapshot)

// ── Requests ──

let calls = 0
const traceId = (terminalId: string) => `APP${terminalId.slice(-5, -1)}${Math.floor(Date.now() / 1000)}-${String(++calls).padStart(5, '0')}` // i18n-ok
const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/New_York'

type Answer = { code?: number; msg?: string; result?: Record<string, unknown> | null }

async function post(region: Account['region'], path: string, body: object): Promise<Answer> {
  let answer: Answer
  try {
    answer = await invoke<Answer>('vesync_request', { region, path, body })
  } catch (error) {
    if (typeof error === 'string' && error.startsWith('HTTP ')) throw new VesyncError('server', error)
    throw new VesyncError('offline', String(error))
  }
  if (typeof answer !== 'object' || answer === null) throw new VesyncError('server', 'Empty answer') // i18n-ok: details for the console
  return answer
}

function check(answer: Answer) {
  const code = answer.code ?? 0
  if (code !== 0) throw new VesyncError(problemOf(code), `${code} ${answer.msg ?? ''}`.trim(), code)
}

// The country VeSync files the account under, from the system's language ("fr-FR" → FR): it
// picks the server. A wrong guess is fixed by VeSync's "other region" answer (signIn).
function guessCountry() {
  const region = new Intl.Locale(navigator.language).maximize().region
  return region?.toUpperCase() ?? 'US'
}

function newTerminalId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return '2' + Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

// Signs in, then finds the purifier. Throws a VesyncError (wrong-login, offline…).
export async function signIn(email: string, password: string) {
  if (!isTauri()) throw new VesyncError('not-app')
  const terminalId = load()?.terminalId ?? newTerminalId()
  let countryCode = guessCountry()
  let region: Account['region'] = NON_EU.includes(countryCode) ? 'US' : 'EU'
  const common = {
    acceptLanguage: LANGUAGE,
    accountID: '',
    clientInfo: PHONE_BRAND,
    clientType: CLIENT_TYPE,
    clientVersion: `VeSync ${APP_VERSION}`,
    debugMode: false,
    osInfo: PHONE_OS,
    terminalId,
    timeZone: timeZone(),
    token: '',
  }
  // 1. Email and password → a one-time code
  const auth = await post(region, '/globalPlatform/api/accountAuth/v1/authByPWDOrOTM', {
    ...common,
    email,
    method: 'authByPWDOrOTM',
    password: md5(password),
    authProtocolType: 'generic',
    userCountryCode: countryCode,
    appID: APP_ID,
    sourceAppID: APP_ID,
    traceId: traceId(terminalId),
  })
  check(auth)
  const authorizeCode = String(auth.result?.authorizeCode ?? '')
  if (!authorizeCode) throw new VesyncError('server', 'No authorize code') // i18n-ok
  // 2. The code → the token. An account kept on the other server: VeSync says which, ask again there.
  let login: Answer | null = null
  let bizToken: string | null = null
  for (let attempt = 0; attempt < 2; attempt++) {
    login = await post(region, '/user/api/accountManage/v1/loginByAuthorizeCode4Vesync', {
      ...common,
      method: 'loginByAuthorizeCode4Vesync',
      authorizeCode,
      emailSubscriptions: false,
      userCountryCode: countryCode,
      traceId: traceId(terminalId),
      ...(bizToken ? { bizToken, regionChange: 'lastRegion' } : {}),
    })
    if (login.code !== -11260022 || bizToken) break
    countryCode = String(login.result?.countryCode ?? countryCode).toUpperCase()
    region = login.result?.currentRegion === 'US' ? 'US' : login.result?.currentRegion === 'EU' ? 'EU' : region
    bizToken = String(login.result?.bizToken ?? '')
    if (!bizToken) break
  }
  check(login!)
  const result = login!.result ?? {}
  const token = String(result.token ?? '')
  if (!token) throw new VesyncError('server', 'No token') // i18n-ok
  const signedIn: Account = {
    email,
    token,
    accountID: String(result.accountID ?? ''),
    countryCode: String(result.countryCode ?? countryCode).toUpperCase(),
    region,
    terminalId,
    purifier: null,
  }
  signedIn.purifier = await findPurifier(signedIn)
  save(signedIn)
  if (!signedIn.purifier) throw new VesyncError('no-purifier')
}

export function signOut() {
  save(null)
}

// The account's first supported purifier
async function findPurifier(signedIn: Account): Promise<Purifier | null> {
  const list = await listDevices(signedIn)
  const found = list.find((device) => MODELS.some((model) => model.types.includes(String(device.deviceType))))
  if (!found) return null
  return {
    cid: String(found.cid ?? found.uuid ?? found.macID ?? ''),
    configModule: String(found.configModule ?? ''),
    type: String(found.deviceType),
    name: String(found.deviceName ?? ''),
  }
}

// The account's devices, as VeSync's app lists them (with each one's on/off, mode, speed)
async function listDevices(signedIn: Account): Promise<Record<string, unknown>[]> {
  const answer = await post(signedIn.region, '/cloud/v1/deviceManaged/devices', {
    token: signedIn.token,
    accountID: signedIn.accountID,
    timeZone: timeZone(),
    method: 'devices',
    pageNo: 1,
    pageSize: 100,
    appVersion: APP_VERSION,
    phoneBrand: PHONE_BRAND,
    phoneOS: PHONE_OS,
    acceptLanguage: LANGUAGE,
    traceId: traceId(signedIn.terminalId),
  })
  check(answer)
  return (answer.result?.list ?? []) as Record<string, unknown>[]
}

// Looks for the purifier again (e.g. added to the account after signing in)
export async function refreshPurifier() {
  const signedIn = ready(false)
  try {
    const purifier = await findPurifier(signedIn)
    if (load()?.token !== signedIn.token) throw new VesyncError('signed-out') // signed out meanwhile: stays so
    save({ ...signedIn, purifier })
    if (!purifier) throw new VesyncError('no-purifier')
  } catch (error) {
    throw signedOutOn(error, signedIn)
  }
}

// What the phone's quick settings tile needs to talk to VeSync with SyncR closed (Vesync.kt,
// PurifierStore.kt): JSON, no email; null when signed out or without a purifier
export function tileLink(): string | null {
  const account = load()
  if (!account?.token || !account.purifier) return null
  const { token, accountID, countryCode, region, terminalId } = account
  const { cid, configModule } = account.purifier
  return JSON.stringify({ token, accountID, countryCode, region, terminalId, cid, configModule })
}

function ready(needPurifier = true): Account {
  if (!isTauri()) throw new VesyncError('not-app')
  const account = load()
  if (!account?.token) throw new VesyncError('signed-out')
  if (needPurifier && !account.purifier) throw new VesyncError('no-purifier')
  return account
}

// VeSync refused the token used: forget it (the email stays for signing in again). Not when the
// user signed in again meanwhile: the new token is another one.
function signedOutOn(error: unknown, used: Account) {
  const account = load()
  if (error instanceof VesyncError && error.problem === 'signed-out' && account?.token && account.token === used.token) save({ ...account, token: null })
  return error
}

// One command to the purifier; its answer's inner result. The answer: { code, result: { code, result } }.
async function command(method: string, data: object = {}): Promise<Record<string, unknown>> {
  const signedIn = ready()
  const purifier = signedIn.purifier!
  try {
    const answer = await post(signedIn.region, '/cloud/v2/deviceManaged/bypassV2', {
      acceptLanguage: LANGUAGE,
      accountID: signedIn.accountID,
      appVersion: APP_VERSION,
      cid: purifier.cid,
      configModule: purifier.configModule,
      debugMode: false,
      method: 'bypassV2',
      phoneBrand: PHONE_BRAND,
      phoneOS: PHONE_OS,
      traceId: traceId(signedIn.terminalId),
      timeZone: timeZone(),
      token: signedIn.token,
      userCountryCode: signedIn.countryCode,
      deviceId: purifier.cid,
      configModel: purifier.configModule,
      payload: { method, source: 'APP', data },
    })
    check(answer)
    const outer = (answer.result ?? {}) as Answer
    check(outer)
    return (outer.result ?? {}) as Record<string, unknown>
  } catch (error) {
    throw signedOutOn(error, signedIn)
  }
}

// ── The purifier ──

export interface PurifierStatus {
  on: boolean
  mode: PurifierMode
  level: number // fan speed 1–3 (manual)
  filter: number // filter life, %
  airLevel: number | null // 1 very good · 2 good · 3 moderate · 4 poor (the purifier's ring)
  pm25: number | null // µg/m³
  display: boolean
  childLock: boolean
  preference: AutoPreference | null // in Auto mode
  roomSize: number | null // sent back with the preference, as the app does
  // It turns the purifier off: seconds in all, and left at `since` (ms)
  timer: { id: number; total: number; remain: number; since: number } | null
}

// The status request answers with the purifier's last full report, which it sends about every
// 3 min: it missed changes for minutes, even ones made with its own buttons. The device list
// follows them within seconds (checked 2026-12-18), so on/off, mode, speed and the ring's color
// come from it; PM2.5, filter, display, lock and preference from the report (a few minutes old).
export async function readStatus(): Promise<PurifierStatus> {
  const signedIn = ready()
  const [result, listed] = await Promise.all([command('getPurifierStatus'), listedPurifier(signedIn)])
  const config = (result.configuration ?? {}) as Record<string, unknown>
  const auto = (config.auto_preference ?? null) as Record<string, unknown> | null
  const number = (value: unknown) => (typeof value === 'number' ? value : null)
  let timer: PurifierStatus['timer'] = null
  try {
    timer = await readTimer()
  } catch (error) {
    if (!(error instanceof VesyncError) || error.problem === 'signed-out') throw error // else: shown without its timer
  }
  const fresh = (listed?.extension ?? {}) as Record<string, unknown>
  const mode = ['auto', 'manual', 'sleep'].find((known) => known === fresh.mode) ?? result.mode
  const speed = Number(fresh.fanSpeedLevel) // "255" while off
  const ring = Number(fresh.airQualityLevel)
  return {
    on: listed?.deviceStatus === 'on' || listed?.deviceStatus === 'off' ? listed.deviceStatus === 'on' : result.enabled === true,
    mode: (['auto', 'manual', 'sleep'].includes(String(mode)) ? mode : 'manual') as PurifierMode,
    level: speed >= 1 && speed <= 9 ? speed : (number(result.level) ?? 1),
    filter: number(result.filter_life) ?? 0,
    airLevel: ring >= 1 && ring <= 4 ? ring : number(result.air_quality),
    pm25: number(result.air_quality_value),
    display: result.display === true || config.display === true,
    childLock: result.child_lock === true,
    preference: (auto?.type as AutoPreference | undefined) ?? null,
    roomSize: number(auto?.room_size),
    timer,
  }
}

// The purifier as the device list shows it (null: not there, or the list didn't answer: the report alone)
async function listedPurifier(signedIn: Account): Promise<Record<string, unknown> | null> {
  try {
    return (await listDevices(signedIn)).find((device) => device.cid === signedIn.purifier?.cid) ?? null
  } catch (error) {
    if (error instanceof VesyncError && error.problem === 'signed-out') throw signedOutOn(error, signedIn)
    return null
  }
}

// The purifier's timer (null: none)
export async function readTimer(): Promise<PurifierStatus['timer']> {
  const timers = ((await command('getTimer')).timers ?? []) as Record<string, unknown>[]
  return timers[0] ? { id: Number(timers[0].id), total: Number(timers[0].total), remain: Number(timers[0].remain), since: Date.now() } : null
}

export const setPower = (on: boolean) => command('setSwitch', { enabled: on, id: 0 })
// Manual = a fan speed (as VeSync's app: there's no "manual" mode request)
export const setMode = (mode: PurifierMode, level = 1) =>
  mode === 'manual' ? setLevel(level) : command('setPurifierMode', { mode })
export const setLevel = (level: number) => command('setLevel', { id: 0, level, type: 'wind' })
export const setPreference = (type: AutoPreference, roomSize = 800) => command('setAutoPreference', { type, room_size: roomSize })
export const setDisplay = (on: boolean) => command('setDisplay', { state: on })
export const setChildLock = (on: boolean) => command('setChildLock', { child_lock: on })
export const setTimer = (seconds: number) => command('addTimer', { action: 'off', total: seconds })
export const clearTimer = (id: number) => command('delTimer', { id })
export const resetFilter = () => command('resetFilter')

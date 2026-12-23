import { decrypt, encrypt, forgetKey, getKey } from './crypto'
import { deviceName } from './device'
import { deleteFile, disconnect, download, listFolder, upload } from './dropbox'
import { read, write } from './localState'

// When each device last synced, for Settings → Sync: /devices/<id> in Dropbox, one small encrypted
// file per device. Sync writes this device's own (noteDeviceSync) and never reads the others':
// only the Sync page does (otherDevices).

export interface Device {
  id: string // random, made once on each device
  device: string // its kind: "PC", "phone", "browser" (device.ts)
  syncedAt: number
}

const FOLDER = '/devices'
const ID_KEY = 'syncr.deviceId'
const NOTED_KEY = 'syncr.deviceNotedAt'
const MINUTE_MS = 60_000
const AFTER_CHANGES_MS = MINUTE_MS // the page shows minutes: more often would only wake the other devices
const IDLE_MS = 60 * MINUTE_MS
const HIDDEN_AFTER_MS = 30 * 24 * 60 * MINUTE_MS
const LEAVE_MS = 3000 // Disconnect waits this long at most for this device's file to go

function deviceId() {
  let id = read<string | null>(ID_KEY, null)
  if (!id) write(ID_KEY, (id = crypto.randomUUID()))
  return id
}

// A step of each sync (sync.ts). changed: this sync sent or received something. Each write wakes
// the other devices, so never in answer to theirs alone: they would wake each other without end.
export async function noteDeviceSync(key: CryptoKey, changed: boolean) {
  const now = Date.now()
  const since = now - read(NOTED_KEY, 0)
  // Below 0: the clock was set back since
  if (since >= 0 && since < (changed ? AFTER_CHANGES_MS : IDLE_MS)) return
  const device: Device = { id: deviceId(), device: deviceName(), syncedAt: now }
  await upload(`${FOLDER}/${device.id}`, await encrypt(key, new TextEncoder().encode(JSON.stringify(device))), 'overwrite')
  write(NOTED_KEY, now)
}

// The other devices seen in the last 30 days, last synced first
export async function otherDevices(): Promise<Device[]> {
  const key = await getKey()
  if (!key) return []
  const own = `${FOLDER}/${deviceId()}`
  const files = (await listFolder(FOLDER)).filter((file) => file.path !== own)
  const devices = await Promise.all(files.map((file) => readDevice(file.path, key)))
  return devices
    .filter((device) => device !== null)
    .filter((device) => Date.now() - device.syncedAt < HIDDEN_AFTER_MS)
    .sort((a, b) => b.syncedAt - a.syncedAt)
}

// Disconnect: this device's file goes first, so the others stop showing it (no answer, or offline:
// they hide it after 30 days), then the sign-in and the key. The notes stay on this device.
export async function leaveSync() {
  write(NOTED_KEY, Date.now()) // so a sync still running doesn't write it again
  const removed = deleteFile(`${FOLDER}/${deviceId()}`).catch((e) => console.warn('Could not remove this device from Dropbox', e))
  await Promise.race([removed, new Promise((resolve) => window.setTimeout(resolve, LEAVE_MS))])
  await disconnect()
  await forgetKey()
}

// null: gone, unreadable (another passphrase), or another device's file copied over it
async function readDevice(path: string, key: CryptoKey): Promise<Device | null> {
  const raw = await download(path)
  if (!raw) return null
  try {
    const device: Device = JSON.parse(new TextDecoder().decode(await decrypt(key, raw)))
    return `${FOLDER}/${device.id}` === path ? device : null
  } catch {
    return null
  }
}

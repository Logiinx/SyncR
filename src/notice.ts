// What a short message is about: its icon (MessageIcon, UndoMessage.tsx)
export type MessageKind = 'done' | 'synced' | 'info' | 'error' | 'busy'

// A short message under the cloud button (SyncButton.tsx), from anywhere in the app's window
export const showNotice = (text: string, kind: MessageKind = 'info') =>
  window.dispatchEvent(new CustomEvent<Notice>('sync-notice', { detail: { text, kind } }))
export type Notice = { text: string; kind: MessageKind }

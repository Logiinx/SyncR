// The pieces of the sync cloud's drawing (24 × 24): the button (SyncButton.tsx) and the picture in
// Settings → Sync. Colors: index.css, .sync-button and .sync-picture.

export const Cloud = () => <path className="cloud" d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z" />

const padlock = (
  <>
    <rect x="15" y="16" width="8" height="6" rx="1.2" />
    <path d="M16.75 16v-1.5a2.25 2.25 0 0 1 4.5 0V16" />
  </>
)

// The passphrase is needed. Drawn twice: a thicker copy in the background color first, so a gap
// separates it from the cloud.
export const Padlock = () => (
  <>
    <g className="lock-gap">{padlock}</g>
    <g className="lock">{padlock}</g>
  </>
)

// Syncing: a turning ring
export const Ring = () => (
  <>
    <circle className="ring-gap" cx="19" cy="18" r="4.25" />
    <circle className="ring" cx="19" cy="18" r="2.6" />
  </>
)

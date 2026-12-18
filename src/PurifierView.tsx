import { useEffect, useRef } from 'react'
import { usePage } from './animations'
import { openSettings } from './openSettings'
import { PurifierPanel, purifierClass } from './PurifierRemote'
import { send, useLive, watchPurifier } from './purifierLive'

// The phone's Air purifier page (Android app; mockup .claude/mockups/air-purifier.html, P1): the
// PC remote's content (PurifierPanel), at most ~420 px wide, centered. While it's open, the
// purifier is read at Settings → Air purifier → Refresh every (purifierLive.ts), and once right away.
export default function PurifierView() {
  const pageRef = useRef<HTMLElement>(null)
  usePage(pageRef)
  const live = useLive()

  useEffect(() => {
    watchPurifier(true)
    return () => watchPurifier(false)
  }, [])

  return (
    <main className="page purifier-page" ref={pageRef}>
      <div className={purifierClass(live)}>
        <PurifierPanel live={live} change={send} onSettings={() => openSettings('air-purifier')} />
      </div>
    </main>
  )
}

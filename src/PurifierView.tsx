import { useEffect, useRef } from 'react'
import { usePage } from './animations'
import { openSettings } from './openSettings'
import { PurifierPanel, purifierClass } from './PurifierRemote'
import { askPc, askPcQueues, useQueuesBlocked } from './phoneQueues'
import { send, useLive, watchPurifier } from './purifierLive'

// The phone's Air purifier page (Android app; mockup .claude/mockups/air-purifier.html, P1): the
// PC remote's content (PurifierPanel), at most ~420 px wide, centered. While it's open, the
// purifier is read at Settings → Air purifier → Refresh every (purifierLive.ts), and once right away.
// Its queues are the paired PC's (phoneQueues.ts).
export default function PurifierView() {
  const pageRef = useRef<HTMLElement>(null)
  usePage(pageRef)
  const live = useLive()
  const blocked = useQueuesBlocked()

  useEffect(() => {
    watchPurifier(true)
    askPcQueues()
    return () => watchPurifier(false)
  }, [])

  return (
    <main className="page purifier-page" ref={pageRef}>
      <div className={purifierClass(live)}>
        <PurifierPanel live={live} change={send} queue={blocked === null ? undefined : askPc} blocked={blocked ?? ''} onSettings={() => openSettings('air-purifier')} />
      </div>
    </main>
  )
}

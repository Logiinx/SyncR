import { useLayoutEffect, useRef } from 'react'
import { cutMiddle } from './cutMiddle'

// A file's name as a title (VirusTotal's cards and window): 2 lines at most. A longer one loses its
// middle, never its end: ".exe" says what the file is. The whole name shows on hover then.
export default function FileTitle({ name }: { name: string }) {
  const box = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    let width = 0
    let gone = false
    function cut() {
      if (!el || gone) return
      width = el.clientWidth
      const shown = cutMiddle(name, (text) => {
        el.textContent = text
        return el.scrollHeight <= el.clientHeight + 1
      })
      el.textContent = shown
      if (shown === name) el.removeAttribute('title')
      else el.title = name
    }
    cut()
    if (document.fonts.status !== 'loaded') void document.fonts.ready.then(cut) // its letters may be wider
    // The pop-up is wider while an email is open in it
    const observer = new ResizeObserver(() => {
      if (el.clientWidth !== width) cut()
    })
    observer.observe(el)
    return () => {
      gone = true
      observer.disconnect()
    }
  }, [name])
  return <bdi ref={box} className="file-title">{name}</bdi>
}

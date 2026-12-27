import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { plural, t } from './i18n'
import { ImageOff, Moon, ShieldCheck, Sun } from 'lucide-react'
import BackButton from './BackButton'
import CloseButton from './CloseButton'
import ErrorBox from './ErrorBox'
import { openImageViewer } from './ImageViewer'
import MailFilesRow from './MailFilesRow'
import { errorDetails, gmailErrorPasses, gmailErrorText } from './gmail'
import { openLink } from './links'
import { accountColor, MailBar, MailWhen } from './MailCards'
import { fetchMailBody, type MailAction, type MailAlert, type MailBody } from './mailAlerts'
import { CodeLine } from './MailCodeLine'
import { bodyCode } from './mailCode'
import { darkenMail } from './mailDark'
import { addSafeSender, isSafeSender, isTracker, trustFor } from './safeSenders'
import Spinner from './Spinner'
import { blockBrowserMenu } from './browserMenu'
import ContextMenu from './ContextMenu'
import { imageMenuItems } from './image'
import { currentZoom } from './appearance'

const SLOW_MS = 1500 // a mail doesn't wait longer than this for its web images

// A mail opened to read, in the desktop pop-up (which grows into a bigger window meanwhile,
// ReminderPopup.tsx). Head: ‹ Back (to the list), when + account, sender, their real address,
// subject, ✕ (= Done).
// Then the mail, its sign-in code if it has one (MailCodeLine.tsx), then the card's bar across the bottom: Done · Mark as unread · trash.
// The mail shows in a sandboxed frame: no scripts run, and a content policy blocks anything
// from the web (images, fonts, styles: they can tell the sender you opened it) until "Show
// images". Links open in the normal browser. HTML mails show dark: the mail's own dark
// version, or its light colors turned dark (mailDark.ts); "Show original" brings back the
// sender's light design for this opening (not offered when it's the same: a mail made dark).
// The pop-up prepares the reader unseen (loadBody: the text it already downloaded) and only
// shows it once onReady is called: after the first load, with how many pixels wider the mail
// is than the frame (0 if it fits or couldn't load). It returns the pixels it gives (the pop-up
// grows); fitWidth: what's still too wide is scaled down, so it only scrolls up and down.
function MailReader({ alert, onAction, onBack, loadBody = fetchMailBody, fitWidth = false, onReady }: {
  alert: MailAlert
  onAction: (action: MailAction) => void
  onBack: () => void
  loadBody?: (alert: MailAlert) => Promise<MailBody>
  fitWidth?: boolean
  onReady?: (extra: number) => number
}) {
  const [body, setBody] = useState<MailBody | null>(null)
  const [error, setError] = useState<{ text: string; details: string; retry: boolean } | null>(null)
  const [attempt, setAttempt] = useState(0) // Try again after a failed download
  const [images, setImages] = useState(false)
  const [original, setOriginal] = useState(false)
  const [ready, setReady] = useState(false) // the frame is shown once its colors are done
  const [alreadyDark, setAlreadyDark] = useState(false) // dark mode changed nothing
  const frameRef = useRef<HTMLIFrameElement>(null)
  // Right-click on a picture: its address ('' while it loads), where the menu shows
  const [imageMenu, setImageMenu] = useState<{ x: number; y: number; src: string } | null>(null)
  const setUpFor = useRef<Document | null>(null) // the frame's page that onFrameLoad prepared
  const readyFor = useRef<string | null>(null) // the mail onReady was called for
  const tellReady = (extra: number) => {
    if (readyFor.current === alert.key) return 0
    readyFor.current = alert.key
    return onReady?.(extra) ?? 0
  }

  useEffect(() => {
    setBody(null)
    setError(null)
    setImages(false)
    setOriginal(false)
    setAlreadyDark(false)
    let gone = false // another mail opened meanwhile: this one's text would show under its name
    loadBody(alert).then((loaded) => !gone && setBody(loaded), (e) => {
      if (gone) return
      setError({ text: gmailErrorText(e), details: errorDetails(e), retry: gmailErrorPasses(e) })
      tellReady(0)
    })
    return () => {
      gone = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [alert.key, attempt])

  const dark = !!body && !body.plain && !original
  // A safe sender's mail opens with its web images (safeSenders.ts)
  const showImages = images || (!!body && isSafeSender(body.sender))
  const frame = useMemo(() => body && frameDocument(body, showImages, dark), [body, showImages, dark])
  const doc = frame?.doc
  const code = useMemo(() => body && bodyCode(alert, body), [alert, body])
  useEffect(() => {
    setReady(false)
    setImageMenu(null)
  }, [doc])

  // The frame changes width (window resized): fit the mail again
  useEffect(() => {
    const frame = frameRef.current
    if (!fitWidth || !frame) return
    const observer = new ResizeObserver(() => frame.contentDocument && fitToWidth(frame.contentDocument))
    observer.observe(frame)
    return () => observer.disconnect()
  }, [fitWidth, doc])

  // The frame is loaded once every web image has come: after SLOW_MS, the mail shows without
  // waiting for the slow ones (they come in as they arrive)
  useEffect(() => {
    if (!doc) return
    const timer = window.setInterval(() => {
      const frameDoc = frameRef.current?.contentDocument
      if (frameDoc?.URL !== 'about:srcdoc' || frameDoc.readyState === 'loading') return
      window.clearInterval(timer)
      if (frameDoc !== setUpFor.current) onFrameLoad()
    }, SLOW_MS)
    return () => window.clearInterval(timer)
  }, [doc]) // eslint-disable-line react-hooks/exhaustive-deps

  // Links in the mail open in the browser (the frame itself never navigates). Pictures that
  // aren't links and aren't tiny (icons, small logos) open full size (ImageViewer.tsx). Any
  // picture shown (web ones once allowed) has a right-click menu: Copy image, Save image….
  function onFrameLoad() {
    const frameDoc = frameRef.current?.contentDocument
    if (!frameDoc) return
    if (frameDoc === setUpFor.current) {
      // Shown before its last images came: they may have made it wider
      if (fitWidth) fitToWidth(frameDoc)
      return
    }
    setUpFor.current = frameDoc
    blockBrowserMenu(frameDoc) // Refresh, Back… in the email too (browserMenu.ts)
    // After a click in the mail, the keys go to the frame: passed on to SyncR (Escape, shortcuts)
    frameDoc.addEventListener('keydown', (e) => {
      const { key, code, keyCode, ctrlKey, shiftKey, altKey, metaKey, repeat } = e
      const passed = new KeyboardEvent('keydown', { key, code, keyCode, ctrlKey, shiftKey, altKey, metaKey, repeat, bubbles: true, cancelable: true })
      if (!frameRef.current?.dispatchEvent(passed)) e.preventDefault()
    })
    if (dark) {
      const changed = darkenMail(frameDoc)
      // A mail with its own dark version still differs from its original
      if (!changed && !/prefers-color-scheme/i.test(body?.html ?? '')) setAlreadyDark(true)
    }
    const page = frameDoc.documentElement
    const extra = fitWidth ? Math.max(0, page.scrollWidth - page.clientWidth) : 0
    // Given more room: the frame grows with the pop-up (its size observer above fits what's
    // left); no sideways scrollbar meanwhile
    if (tellReady(extra) > 0) page.style.overflowX = 'hidden'
    else if (fitWidth) fitToWidth(frameDoc)
    setReady(true)
    frameDoc.querySelectorAll('img').forEach((img) => {
      const mark = () => viewable(img) && img.classList.add('viewable')
      if (img.complete) mark()
      else img.addEventListener('load', mark, { once: true })
    })
    frameDoc.addEventListener('click', (e) => {
      const target = e.target as Element
      const link = linkOf(target)
      if (link) {
        e.preventDefault()
        const url = linkUrl(link)
        if (url) openLink(url)
      } else if (target instanceof frameDoc.defaultView!.HTMLImageElement && viewable(target)) {
        openImageViewer(target.currentSrc || target.src)
      }
    })
    frameDoc.addEventListener('contextmenu', (e) => {
      const img = e.target as HTMLImageElement
      // By tag name: the frame's elements come from another page, instanceof fails there.
      // A blocked or broken picture (nothing shown) gets no menu.
      if (img.tagName !== 'IMG' || (img.complete && !img.naturalWidth)) return
      e.preventDefault()
      // The frame's mouse position is in its own page's pixels: to the window's screen pixels
      const frame = frameRef.current!
      const box = frame.getBoundingClientRect()
      const zoom = currentZoom()
      setImageMenu({
        x: box.left + (frame.clientLeft + e.clientX) * zoom,
        y: box.top + (frame.clientTop + e.clientY) * zoom,
        src: img.complete ? img.currentSrc || img.src : '',
      })
    })
  }

  return (
    <div className="reminder-alert mail-reader" style={{ '--card-edge': accountColor(alert.account) } as CSSProperties}>
      <div className="mail-reader-head">
        <BackButton onClick={onBack} title={t('Back to the list')} />
        <div className="mail-reader-title">
          <MailWhen alert={alert} />
          <span className="reminder-alert-text">{alert.from}</span>
          <SenderAddress name={alert.from} address={body?.sender} />
          <span className="mail-alert-subject">{alert.subject}</span>
        </div>
        <CloseButton onClick={() => onAction('mail-close')} />
      </div>
      {body && (!body.plain || (body.remoteImages && !showImages)) && (
        <div className="mail-reader-images">
          {body.remoteImages && !showImages && (
            <span className="mail-reader-note">
              <ImageOff size={13} /> {t('Web images blocked')}
            </span>
          )}
          {showImages && !!frame?.trackers && (
            <span className="mail-reader-note" title={t('Hidden images that tell the sender the email was opened: not loaded')}>
              <ShieldCheck size={13} /> {plural(frame.trackers, '{n} tracker blocked', '{n} trackers blocked')}
            </span>
          )}
          <div className="mail-reader-image-buttons">
            {body.remoteImages && !showImages && <button onClick={() => setImages(true)}>{t('Show images')}</button>}
            {body.remoteImages && !showImages && body.sender && (
              <button
                className="mail-reader-always"
                title={t('Always show images in emails from {sender}', { sender: trustFor(body.sender) })}
                onClick={() => {
                  addSafeSender(trustFor(body.sender))
                  setImages(true)
                }}
              >
                <span>{t('Always for {sender}', { sender: trustFor(body.sender) })}</span>
              </button>
            )}
            {!body.plain && !alreadyDark && (
              <button onClick={() => setOriginal(!original)} title={original ? t('Show it dark, like a note') : t('Show the sender’s design (on white)')}>
                {original ? <Moon size={13} /> : <Sun size={13} />} {original ? t('Show dark') : t('Show original')}
              </button>
            )}
          </div>
        </div>
      )}
      {doc ? (
        <iframe
          ref={frameRef}
          className={`mail-reader-frame${body?.plain || dark ? '' : ' html'}`}
          // Dark: asks the mail for its own dark version (prefers-color-scheme); hidden until
          // its colors are done, so it never flashes white
          style={{ colorScheme: body?.plain || dark ? 'dark' : 'light', visibility: ready ? undefined : 'hidden' }}
          title={t('Email')}
          sandbox="allow-same-origin" // no scripts; lets SyncR catch link clicks
          srcDoc={doc}
          onLoad={onFrameLoad}
        />
      ) : (
        <div className="mail-reader-status">
          {error ? (
            <ErrorBox
              title={t('Couldn’t open this email')}
              detail={error.text}
              tooltip={error.details}
              action={error.retry ? { label: t('Try again'), onClick: () => setAttempt((n) => n + 1) } : undefined}
            />
          ) : (
            <Spinner size={16} />
          )}
        </div>
      )}
      {body && <MailFilesRow key={alert.key} alert={alert} files={body.files} />}
      {code && <CodeLine key={`code ${alert.key}`} code={code} />}
      <MailBar opened onAction={onAction} />
      {imageMenu && (
        <ContextMenu x={imageMenu.x} y={imageMenu.y} items={imageMenuItems(imageMenu.src, { save: true })} onClose={() => setImageMenu(null)} />
      )}
    </div>
  )
}

// The sender's real address under their name, which anyone can choose: the part after the @ (who
// really sent it) brighter. Long ones wrap, never cut: their end matters most. It comes with the
// mail's text (undefined: loading, its line is kept free so nothing moves). None when unreadable
// or when it's already what shows as the name.
function SenderAddress({ name, address }: { name: string; address: string | undefined }) {
  if (address === undefined) return <span className="mail-reader-address">{'\u00a0'}</span>
  if (!address || address === name.toLowerCase()) return null
  const at = address.lastIndexOf('@') + 1
  return (
    <span className="mail-reader-address">
      {address.slice(0, at)}<span>{address.slice(at)}</span>
    </span>
  )
}

// HTML links, image-map areas and SVG links (their address can be in xlink:href)
const XLINK = 'http://www.w3.org/1999/xlink'
const rawHref = (link: Element) => link.getAttribute('href') ?? link.getAttributeNS(XLINK, 'href')

// The link around an element, or null: an <a> without an address (a named anchor) doesn't count
function linkOf(el: Element) {
  for (let link = el.closest?.('a, area'); link; link = link.parentElement?.closest('a, area') ?? null) {
    if (rawHref(link) !== null) return link
  }
  return null
}

// Its full address, '' if it has none (empty, a spot in the mail itself, or a relative address,
// which would point into SyncR). Read the way the browser reads it, so "//site.com/…" gets the
// https: of the page around the frame.
function linkUrl(link: Element) {
  const href = rawHref(link)!.trim()
  if (!href || href.startsWith('#')) return ''
  try {
    const url = new URL(href, link.baseURI)
    return url.origin === location.origin ? '' : url.href
  } catch {
    return ''
  }
}

// A picture worth opening full size: not inside a link, at least 50 px both ways (real size)
const viewable = (img: HTMLImageElement) =>
  !linkOf(img) && img.naturalWidth >= 50 && img.naturalHeight >= 50

// Scales the mail down (CSS zoom, so the page gets shorter too) when it's wider than the frame
function fitToWidth(doc: Document) {
  const page = doc.documentElement
  if (!doc.body) return // not loaded yet
  doc.body.style.zoom = ''
  page.style.overflowX = ''
  const room = page.clientWidth
  const wide = page.scrollWidth
  if (!room || wide <= room) return
  doc.body.style.zoom = String(room / wide)
  page.style.overflowX = 'hidden' // a pixel left over by rounding
}

// The frame's page: a content policy (blocks the web unless images are shown), base styles
// (plain text and dark HTML in the app's colors, the original HTML on white, as it's made
// for it), then the mail, cleaned of what could act on its own (scripts, refresh, frames).
// Dark: the mail's colors are turned dark once it's loaded (onFrameLoad).
function frameDocument(body: MailBody, images: boolean, dark: boolean) {
  const { html, trackers } = cleanHtml(body.html)
  const web = images ? ' https: http:' : ''
  const policy = `default-src 'none'; style-src 'unsafe-inline'${web}; img-src data:${web}; font-src data:${web}`
  const app = getComputedStyle(document.documentElement)
  const [bg, text, link] = ['--bg-raised', '--text', '--link'].map((name) => app.getPropertyValue(name))
  const colors = body.plain || dark ? `background: ${bg}; color: ${text};` : 'background: #fff; color: #222;'
  const links = body.plain ? `a { color: ${link}; }` : ''
  // Plain text: lines stay short enough to read in a wide window (Mail tab)
  const lines = body.plain ? 'max-width: 800px;' : ''
  const doc = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<style>
  html, body { margin: 0; }
  body { font: 14px/1.5 system-ui, sans-serif; overflow-wrap: anywhere; ${colors} }
  body > div { min-height: 100vh; padding: 12px 14px; box-sizing: border-box; }
  img { max-width: 100%; height: auto; }
  img[src^="cid:"] { display: none; }
  img.viewable { cursor: zoom-in; }
  pre { margin: 0; font: inherit; white-space: pre-wrap; ${lines} }
  ${links}
</style>
${html}`
  return { doc, trackers }
}

// The mail's own styles and body, without scripts, frames, <meta> (refresh), <base>, <link>
// (outside styles) and tracking pixels (counted, for "N trackers blocked"). A form goes but not
// what's in it (some newsletters are one big form). The body's own color, style and class are
// kept on a wrapper that fills the page.
function cleanHtml(html: string) {
  const parsed = new DOMParser().parseFromString(html, 'text/html') // scripts don't run here
  parsed.querySelectorAll('script, noscript, iframe, frame, object, embed, meta, base, link').forEach((el) => el.remove())
  parsed.querySelectorAll('form').forEach((el) => el.replaceWith(...el.childNodes))
  // Tracking pixels never load, even with images shown (safeSenders.ts)
  const trackers = [...parsed.querySelectorAll('img')].filter(isTracker)
  trackers.forEach((el) => el.remove())
  // <img name="defaultView"> would hide the frame's own document.defaultView (and the like)
  // from SyncR's code, which then stops darkening the mail or catching its links
  parsed.querySelectorAll('img[name]').forEach((el) => el.removeAttribute('name'))
  // Only HTML styles move up: an SVG <style> keeps markup (comments) that would turn into
  // real tags once it's read again as HTML
  const htmlStyles = [...parsed.querySelectorAll('style')].filter((el) => el.namespaceURI === 'http://www.w3.org/1999/xhtml')
  const styles = htmlStyles.map((el) => el.outerHTML).join('')
  htmlStyles.forEach((el) => el.remove())
  const wrapper = parsed.createElement('div')
  const bgcolor = parsed.body.getAttribute('bgcolor') // old-style page color: only works on <body>
  wrapper.setAttribute('style', `${bgcolor ? `background-color: ${bgcolor}; ` : ''}${parsed.body.getAttribute('style') ?? ''}`)
  const className = parsed.body.getAttribute('class')
  if (className) wrapper.setAttribute('class', className)
  wrapper.innerHTML = parsed.body.innerHTML
  return { html: `${styles}</head><body>${wrapper.outerHTML}</body></html>`, trackers: trackers.length }
}

export default MailReader

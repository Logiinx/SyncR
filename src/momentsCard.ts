import { isNodeEmpty, mergeAttributes, Node, type Editor, type JSONContent } from '@tiptap/react'
import { Plugin, type EditorState } from '@tiptap/pm/state'
import { Fragment, Slice, type Node as PMNode, type Schema } from '@tiptap/pm/model'
import { Copy, ExternalLink, Play, Trash2 } from 'lucide-react'
import { shortDate } from './dates'
import { t } from './i18n'
import { copyImage, showAttachment } from './image'
import { openLink } from './links'
import type { MenuItem } from './ContextMenu'
import { askVideoGone, isVideoGone, onVideoGone } from './momentsGone'
import { siteLogo } from './siteLogos'
import { wordsIn } from './textDoc'
import { openLinkOrPlay, playsHere } from './videoLinks'
import { momentLink } from './videoPlayer'
import { videoClock } from './videoPositions'
import { shortTitle } from './videoShortTitle'

// The card of a video's moments, in notes and Board cards ("Note at 12:34…" in the player; mockup
// video-moments.html 1A + 2A): the video's title and channel, then each moment, its picture beside
// your words. All of it is in the note, so it stays readable once the site has deleted the video:
// it then says so, and its pictures no longer play (momentsGone.ts).
// One moment: your words first, the video under them (.single in index.css).

type Platform = 'youtube' | 'twitch'

export interface MomentsVideo {
  video: string // "twitch-123", as in the Video tab
  title: string
  channel: string | null
  published: number | null // ms
}

export interface MomentAttrs {
  at: number // seconds
  image: string | null // the exact picture of that moment: an attachment, like a note's pictures
  picture: string | null // none could be taken: the address of the video's own picture
}

const platformOf = (video: string): Platform => (video.startsWith('youtube-') ? 'youtube' : 'twitch')
const linkAt = (video: string, at: number) => momentLink({ id: video, platform: platformOf(video) }, at)
const goneWords = (video: string) => t('No longer on {site}', { site: platformOf(video) === 'youtube' ? 'YouTube' : 'Twitch' })
const titleOf = (attrs: Partial<MomentsVideo>) => shortTitle({ platform: platformOf(attrs.video ?? ''), title: attrs.title ?? '' })

// The card in plain text (search, the note's name, copying it): the video, then "12:34 your words"
export function momentsText(card: JSONContent) {
  const { channel, ...attrs } = (card.attrs ?? {}) as MomentsVideo
  const moments = (card.content ?? []).map((moment) => {
    const words = (moment.content ?? []).map(wordsIn).join('\n')
    return `${videoClock(moment.attrs?.at ?? 0)} ${words}`.trimEnd()
  })
  return [[titleOf(attrs), channel].filter(Boolean).join(' · '), ...moments].join('\n')
}

// Where each part on screen is in its note, for the menu
const places = new WeakMap<Element, () => number | undefined>()

const number = (name: string) => (element: HTMLElement) => (element.hasAttribute(name) ? Number(element.getAttribute(name)) || 0 : null)
const text = (name: string) => (element: HTMLElement) => element.getAttribute(name) || null
const html = (key: string, name: string) => (attrs: Record<string, unknown>) => (attrs[key] == null ? {} : { [name]: attrs[key] })

export const VideoMoments = Node.create({
  name: 'videoMoments',
  group: 'block',
  content: 'videoMoment+', // i18n-ok
  isolating: true, // Backspace, Enter… in the words never break the card

  addAttributes() {
    return {
      video: { default: '', parseHTML: text('data-video-moments'), renderHTML: html('video', 'data-video-moments') },
      title: { default: '', parseHTML: text('data-title'), renderHTML: html('title', 'data-title') },
      channel: { default: null, parseHTML: text('data-channel'), renderHTML: html('channel', 'data-channel') },
      published: { default: null, parseHTML: number('data-published'), renderHTML: html('published', 'data-published') },
    }
  },

  parseHTML() {
    return [{ tag: 'div[data-video-moments]' }] // i18n-ok
  },

  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes), 0]
  },

  // Only some of its words copied: just them
  renderText({ node, pos, range }: { node: PMNode; pos: number; range?: { from: number; to: number } }) {
    const start = pos + 1
    if (!range || (range.from <= pos && range.to >= pos + node.nodeSize)) return momentsText(node.toJSON())
    return node.textBetween(Math.max(0, range.from - start), Math.min(node.content.size, range.to - start), '\n', '\n')
  },

  addNodeView() {
    return ({ node, getPos }) => {
      const dom = element('div', 'moments-card')
      const inside = element('div', 'moments-in')
      const head = element('div', 'moments-head')
      const list = element('div', 'moments-list')
      head.contentEditable = 'false'
      inside.append(head, list)
      dom.append(inside)
      places.set(dom, getPos)
      const show = (now: PMNode) => {
        const { video, channel, published } = now.attrs as MomentsVideo
        const title = element('span', 'link-card-title', titleOf(now.attrs))
        title.title = now.attrs.title
        const line = element('span', 'link-card-line')
        line.innerHTML = siteLogo(linkAt(video, 0))
        const gone = isVideoGone(video)
        const about = [channel && element('span', 'card-author', channel), published && shortDate(published)].filter((one) => !!one)
        about.forEach((one, i) => (i ? line.append(' · ', one as string) : line.append(one as string)))
        if (gone) line.append(element('span', 'moments-gone-dot', ' · '), element('span', 'moments-gone', goneWords(video)))
        head.replaceChildren(title, line)
        dom.classList.toggle('single', now.childCount === 1)
        dom.classList.toggle('gone', gone)
      }
      show(node)
      let shown = node
      let stop = () => {}
      const watch = (video: string) => {
        stop()
        stop = onVideoGone(video, () => show(shown))
        askVideoGone(video)
      }
      watch(node.attrs.video)
      // A note left open for days: asked again (once a day at most)
      dom.addEventListener('pointerenter', () => askVideoGone(shown.attrs.video))
      return {
        dom,
        contentDOM: list,
        update: (now) => {
          if (now.type !== shown.type) return false
          if (!now.sameMarkup(shown) || now.childCount !== shown.childCount) show(now)
          if (now.attrs.video !== shown.attrs.video) watch(now.attrs.video)
          shown = now
          return true
        },
        ignoreMutation: (change) => change.type !== 'selection' && !list.contains(change.target),
        destroy: () => stop(),
      }
    }
  },

  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          // The words are plain lines: lists, titles, tables… pasted in them become lines too, or the
          // editor would cut the card in two to fit them. Pictures and dividers go under the card.
          handlePaste: (view, _event, slice) => {
            if (!inMoment(view.state)) return false
            const pasted = linesOf(slice.content, view.state.schema)
            if (!pasted) return false
            const { lines, others } = pasted
            const { tr } = view.state
            if (lines.length) tr.replaceSelection(new Slice(Fragment.from(lines), 1, 1))
            else tr.deleteSelection()
            const { $from } = tr.selection
            for (let depth = $from.depth; depth > 0; depth--) {
              if ($from.node(depth).type.name === 'videoMoments') tr.insert($from.after(depth), others)
            }
            view.dispatch(tr.scrollIntoView().setMeta('paste', true))
            return true
          },
        },
      }),
    ]
  },
})

export const VideoMoment = Node.create({
  name: 'videoMoment',
  content: 'paragraph+', // i18n-ok
  isolating: true,
  selectable: false,

  addAttributes() {
    return {
      at: { default: 0, parseHTML: number('data-video-moment'), renderHTML: html('at', 'data-video-moment') },
      image: { default: null, parseHTML: text('data-image'), renderHTML: html('image', 'data-image') },
      picture: { default: null, parseHTML: text('data-picture'), renderHTML: html('picture', 'data-picture') },
    }
  },

  parseHTML() {
    return [{ tag: 'div[data-video-moment]', context: 'videoMoments/' }] // i18n-ok
  },

  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes), 0]
  },

  addNodeView() {
    return ({ node, editor, getPos }) => {
      const { at, image, picture } = node.attrs as MomentAttrs
      const dom = element('div', 'moment-row')
      const shot = element('div', 'moment-shot')
      const words = element('div', 'moment-words')
      words.dataset.placeholder = t('Add your words')
      shot.contentEditable = 'false'
      const img = document.createElement('img')
      img.alt = ''
      img.draggable = false
      const play = element('span', 'moment-play')
      play.innerHTML = '<svg viewBox="0 0 24 24"><path d="M7 4v16l13-8z"/></svg>'
      shot.append(img, play, element('span', 'moment-time', videoClock(at)))
      dom.append(shot, words)
      places.set(dom, getPos)
      let hide: (() => void) | undefined
      if (image) hide = showAttachment(image, img, shot)
      else {
        img.referrerPolicy = 'no-referrer'
        img.onerror = () => shot.classList.add('missing')
        if (picture?.startsWith('https://')) img.src = picture
        else shot.classList.add('missing')
      }

      const video = (): string | null => {
        const pos = getPos()
        const card = typeof pos === 'number' ? editor.state.doc.resolve(pos).parent : null
        return card?.type.name === 'videoMoments' ? card.attrs.video : null
      }
      // Like a link card: a click plays it and leaves the cursor where it is
      shot.addEventListener('mousedown', (event) => event.preventDefault())
      shot.addEventListener('mouseenter', () => {
        const id = video()
        if (!id) shot.title = ''
        else if (isVideoGone(id)) shot.title = goneWords(id)
        else shot.title = playsHere(linkAt(id, at)) ? t('Play from {time}', { time: videoClock(at) }) : t('Open in browser')
      })
      shot.addEventListener('click', (event) => {
        event.preventDefault()
        event.stopPropagation()
        const id = video()
        if (id && !isVideoGone(id) && event.detail <= 1) openLinkOrPlay(linkAt(id, at)) // a double-click opens it once
      })

      const empty = (now: PMNode) => dom.classList.toggle('no-words', now.childCount === 1 && !now.firstChild!.childCount)
      empty(node)
      let shown = node
      return {
        dom,
        contentDOM: words,
        // Another moment or picture: drawn again
        update: (now) => {
          if (!now.sameMarkup(shown)) return false
          shown = now
          empty(now)
          return true
        },
        stopEvent: (event) => event.target instanceof Element && shot.contains(event.target) && event.type !== 'contextmenu',
        ignoreMutation: (change) => change.type !== 'selection' && !words.contains(change.target),
        destroy: () => hide?.(),
      }
    }
  },
})

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, words?: string) {
  const node = document.createElement(tag)
  node.className = className
  if (words) node.textContent = words
  return node
}

// The cursor or selection is in one moment's words
export function inMoment({ selection: { $from, $to } }: EditorState) {
  const depth = $from.sharedDepth($to.pos)
  for (let d = depth; d > 0; d--) if ($from.node(d).type.name === 'videoMoment') return true
  return false
}

// Nothing in a card or note. A moment without words isn't nothing, though the editor takes it for empty.
export function isBlank(doc: PMNode) {
  let moments = false
  doc.descendants((node) => {
    moments ||= node.type.name === 'videoMoments'
    return !moments
  })
  return !moments && isNodeEmpty(doc)
}

// Pasted blocks as plain lines, and the ones that have no text (pictures, dividers). null: they
// already are plain lines.
function linesOf(content: Fragment, schema: Schema) {
  const lines: PMNode[] = []
  const others: PMNode[] = []
  let plain = true
  content.forEach((node) => (plain &&= node.isInline || node.type.name === 'paragraph'))
  if (plain) return null
  content.descendants((node) => {
    if (node.isBlock && node.isAtom) others.push(node)
    if (!node.isTextblock) return !node.isAtom
    const fits = schema.nodes.paragraph.validContent(node.content)
    const words = node.textBetween(0, node.content.size, ' ', ' ')
    if (fits) lines.push(schema.nodes.paragraph.create(null, node.content))
    else if (words) lines.push(schema.nodes.paragraph.create(null, schema.text(words)))
    return false
  })
  return { lines, others }
}

// The right-click menu (long press) on a moment's picture, or on the video's title; null elsewhere:
// the words keep the normal menu. canDelete: with "Delete this moment". Video gone from its site:
// nothing that needs it (a link to it leads nowhere).
export function momentMenu(editor: Editor, target: HTMLElement, canDelete: boolean) {
  const cardPart = target.closest<HTMLElement>('.moments-card')
  const shot = target.closest<HTMLElement>('.moment-shot')
  if (!cardPart || !editor.view.dom.contains(cardPart) || !(shot || target.closest('.moments-head'))) return null
  const cardPos = places.get(cardPart)?.()
  const card = cardPos === undefined ? null : editor.state.doc.nodeAt(cardPos)
  if (cardPos === undefined || card?.type.name !== 'videoMoments') return null
  const momentPos = shot ? places.get(shot.parentElement!)?.() : undefined
  const moment = momentPos === undefined ? null : editor.state.doc.nodeAt(momentPos)
  if (shot && !moment) return null

  const at: number = moment?.attrs.at ?? 0
  const time = videoClock(at)
  const href = linkAt(card.attrs.video, at)
  const gone = isVideoGone(card.attrs.video)
  const items: MenuItem[] = []
  if (!gone && moment && playsHere(href)) items.push({ label: t('Play from {time}', { time }), icon: Play, onClick: () => openLinkOrPlay(href) })
  if (!gone) items.push({ label: moment ? t('Copy link at {time}', { time }) : t('Copy link'), icon: Copy, onClick: () => void navigator.clipboard.writeText(href) })
  const src = shot?.querySelector('img')?.getAttribute('src') ?? ''
  if (moment) items.push({ label: t('Copy image'), icon: Copy, disabled: !src, hint: !src && moment.attrs.image ? t('Still downloading') : undefined, onClick: () => void copyImage(src) })
  if (!gone) items.push({ label: t('Open in browser'), icon: ExternalLink, onClick: () => openLink(href) })
  const menu = { items, header: { title: titleOf(card.attrs), subtitle: (card.attrs.channel as string | null) ?? undefined } }
  if (!canDelete) return items.length ? menu : null
  // The last moment goes with its card. Only what was right-clicked: a sync meanwhile can move things.
  const whole = !moment || card.childCount === 1
  const pos = whole ? cardPos : momentPos!
  const node = whole ? card : moment
  items.push({
    label: moment ? t('Delete this moment') : t('Delete these moments'),
    icon: Trash2,
    danger: true,
    onClick: () => {
      if (editor.state.doc.nodeAt(pos)?.eq(node)) editor.chain().focus().deleteRange({ from: pos, to: pos + node.nodeSize }).run()
    },
  })
  return menu
}

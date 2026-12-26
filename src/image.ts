import { Node, type Editor } from '@tiptap/react'
import { percentText, t } from './i18n'
import { showAppMessage } from './appMessage'
import { Plugin, TextSelection, type Transaction } from '@tiptap/pm/state'
import { db } from './db'
import { readyBlob } from './sealing'
import { openImageViewer } from './ImageViewer'
import { invoke } from '@tauri-apps/api/core'
import { Copy, Download, Scaling } from 'lucide-react'
import type { MenuItem } from './ContextMenu'
import { isPcApp } from './platform'
import { fromBase64, toBase64 } from './base64'
import { currentZoom } from './appearance'
import { outOfTitle } from './dragSections'

const MAX_WIDTH = 2000 // wider images are scaled down
const JPEG_QUALITY = 0.85

// Prepares an image file for storing: scales it down if it's wider than MAX_WIDTH.
// Screenshots (PNG) stay PNG so text stays sharp; everything else becomes JPEG (smaller).
// Throws if the browser can't read the image (e.g. HEIC on some phones).
async function prepareImage(file: Blob): Promise<{ blob: Blob; width: number; height: number }> {
  const bitmap = await createImageBitmap(file)
  const { width, height } = bitmap
  const keepAsIs = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(file.type)
  if (width <= MAX_WIDTH && keepAsIs) {
    bitmap.close()
    return { blob: file, width, height }
  }

  const scale = Math.min(1, MAX_WIDTH / width)
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(width * scale)
  canvas.height = Math.round(height * scale)
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  const type = file.type === 'image/png' ? 'image/png' : 'image/jpeg'
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, JPEG_QUALITY))
  if (!blob) throw new Error('Could not convert the image') // i18n-ok
  return { blob, width: canvas.width, height: canvas.height }
}

// Saves an image on this device and returns what the note needs to show it.
export async function addAttachment(file: Blob) {
  const { blob, width, height } = await prepareImage(file)
  const id = crypto.randomUUID()
  await db.attachments.add({ id, blob: await readyBlob(blob), createdAt: Date.now() }) // readyBlob: see sealing.ts
  return { id, width, height }
}

// Shown images, by attachment id, the most recently used last. Kept so switching notes doesn't
// reload them, but only the latest KEEP_URLS that aren't on screen: the PC app runs for weeks,
// every picture ever shown would pile up in memory. A dropped one reloads from the device.
const KEEP_URLS = 30
const urls = new Map<string, string>()
const loading = new Map<string, Promise<string | undefined>>() // one load per picture at a time
const onScreen = new Map<string, number>() // how many pictures on screen show each id

function attachmentUrl(id: string): Promise<string | undefined> {
  const url = urls.get(id)
  if (url) {
    urls.delete(id)
    urls.set(id, url) // now the most recently used
    return Promise.resolve(url)
  }
  let pending = loading.get(id)
  if (!pending) {
    pending = (async () => {
      const attachment = await db.attachments.get(id)
      if (!attachment) return undefined
      const url = URL.createObjectURL(attachment.blob)
      urls.set(id, url)
      dropOldUrls()
      return url
    })().finally(() => loading.delete(id))
    loading.set(id, pending)
  }
  return pending
}

// Frees the oldest pictures past KEEP_URLS, skipping the ones on screen
function dropOldUrls() {
  let extra = urls.size - KEEP_URLS
  for (const [id, url] of urls) {
    if (extra <= 0) break
    if (onScreen.has(id)) continue
    URL.revokeObjectURL(url)
    urls.delete(id)
    extra--
  }
}

function showing(id: string, change: 1 | -1) {
  const count = (onScreen.get(id) ?? 0) + change
  if (count > 0) onScreen.set(id, count)
  else onScreen.delete(id)
}

// Shows a stored picture in img. While it isn't on this device yet (sync is still downloading it),
// its box has the class "missing". Gives what to call once it's no longer shown.
export function showAttachment(id: string, img: HTMLImageElement, box: HTMLElement) {
  showing(id, 1)
  const load = async () => {
    const url = await attachmentUrl(id)
    box.classList.toggle('missing', !url)
    if (url) {
      img.src = url
      window.removeEventListener('attachments-changed', load)
    }
  }
  // Sync downloaded images: try again
  window.addEventListener('attachments-changed', load)
  void load()
  return () => {
    window.removeEventListener('attachments-changed', load)
    showing(id, -1)
  }
}

// After inserting an image, the image is selected, so typing or pasting would replace it.
// Instead, put the cursor on the line below it (adding an empty line if there's none).
// (Found by its id: put in the middle of a text, it isn't always the selected thing.)
const cursorBelow = (id: string) => ({ tr }: { tr: Transaction }) => {
  let after = -1
  tr.doc.descendants((node, pos) => {
    if (node.type.name === 'image' && node.attrs.id === id) after = pos + node.nodeSize
    return after < 0
  })
  if (after < 0) return true
  if (!tr.doc.resolve(after).nodeAfter?.isTextblock) {
    tr.insert(after, tr.doc.type.schema.nodes.paragraph.create())
  }
  tr.setSelection(TextSelection.create(tr.doc, after + 1))
  return true
}

// An image in a note, on its own line. The note stores only the attachment id and the size
// (the size reserves the space before the image has loaded, so the page doesn't jump).
// size: the share of the note width it was made to take (Size › in its menu), null = full width.
// Only our own images are recognized: images in pasted web pages are dropped.
export const Image = Node.create<{ resizable: boolean }>({
  name: 'image',
  group: 'block',
  atom: true, // one unit: can be selected, deleted, copied, but has no editable inside
  draggable: true,

  // Board cards turn it off: their pictures always take the card's width
  addOptions() {
    return { resizable: true }
  },

  addAttributes() {
    return {
      id: { default: null, parseHTML: (el) => el.getAttribute('data-attachment') },
      width: { default: null, parseHTML: (el) => Number(el.getAttribute('width')) || null },
      height: { default: null, parseHTML: (el) => Number(el.getAttribute('height')) || null },
      size: { default: null, parseHTML: (el) => Number(el.getAttribute('data-size')) || null },
    }
  },

  parseHTML() {
    return [{ tag: 'img[data-attachment]' }] // i18n-ok
  },

  // Used when copying: pasting it into a note keeps the same image, at the same size
  renderHTML({ node }) {
    const { id, width, height, size } = node.attrs
    return ['img', { 'data-attachment': id, width, height, 'data-size': size }]
  },

  addNodeView() {
    const resizable = this.options.resizable
    return ({ node, editor, getPos }) => {
      const { id } = node.attrs
      let attrs = node.attrs // the latest, for the handle
      // A box around the image. While the image isn't on this device yet (sync is still
      // downloading it), the box shows "Image loading…" at the image's size (index.css reads data-loading).
      const box = document.createElement('div')
      box.className = 'note-image'
      box.dataset.loading = t('Image loading…')
      // Its real size, or the share of the note width it was given, whichever is smaller
      // (never bigger than the real picture: it would get blurry). index.css keeps it within the note.
      const showSize = ({ width, height, size }: Record<string, number | null>) => {
        const real = width ? `${width}px` : ''
        const share = resizable && size ? `${size}%` : ''
        box.style.width = real && share ? `min(${share}, ${real})` : share || real
        box.style.aspectRatio = width && height ? `${width} / ${height}` : ''
      }
      showSize(node.attrs)
      const img = document.createElement('img')
      box.append(img)
      const hide = showAttachment(id, img, box)

      // Click / tap = full-screen view (dragging the image doesn't count as a click)
      img.addEventListener('click', () => openImageViewer(img.src))
      if (resizable) addResizeHandle(box, () => attrs, showSize, (size) => {
        const pos = getPos()
        if (typeof pos !== 'number' || editor.state.doc.nodeAt(pos)?.attrs.id !== id) return
        editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...attrs, size }))
      }, () => editor.isEditable)
      return {
        dom: box,
        // A new size: change the box only (redrawing it would reload the picture and flash)
        update: (updated) => {
          if (updated.type !== node.type || updated.attrs.id !== id) return false
          attrs = updated.attrs
          showSize(attrs)
          return true
        },
        // The handle's presses are its own: the editor doesn't select or drag the picture with them
        stopEvent: (e) => e.target instanceof Element && !!e.target.closest('.note-image-handle'),
        destroy: hide,
      }
    }
  },

  // Pasted image files (e.g. from the snipping tool) go where the cursor is,
  // dropped image files go where they're dropped
  addProseMirrorPlugins() {
    const editor = this.editor
    return [
      new Plugin({
        props: {
          handlePaste: (_view, event) => {
            const files = imageFiles(event.clipboardData?.files)
            if (files.length === 0 || hasText(event.clipboardData)) return false
            insertImages(editor, files)
            return true
          },
          handleDrop: (view, event, _slice, moved) => {
            const files = imageFiles(event.dataTransfer?.files)
            // moved = an image dragged within the note: let the editor move it
            if (moved || files.length === 0) return false
            const target = view.posAtCoords({ left: event.clientX, top: event.clientY })
            if (target) editor.commands.setTextSelection(target.pos)
            insertImages(editor, files)
            return true
          },
        },
      }),
    ]
  },
})

function imageFiles(files: FileList | undefined): File[] {
  return Array.from(files ?? []).filter((f) => f.type.startsWith('image/'))
}

// Excel, Word and OneNote put a picture of what was copied beside the text itself: the text is
// what's wanted. A copied picture has no text (at most its own <img>).
function hasText(data: DataTransfer | null) {
  const html = data?.getData('text/html')
  return !!html && !!new DOMParser().parseFromString(html, 'text/html').body.textContent?.trim()
}

// Stores the images and inserts them at the cursor, one after the other
export async function insertImages(editor: Editor, files: File[]) {
  for (const file of files) {
    try {
      const attrs = await addAttachment(file)
      // A big photo takes a moment: the note may have been closed meanwhile
      if (editor.isDestroyed) return showAppMessage(t('Image'), t('This image wasn’t added: the note was closed before it was ready.'))
      editor.chain().focus().command(outOfTitle).insertContent({ type: 'image', attrs }).command(cursorBelow(attrs.id)).run()
    } catch (error) {
      console.error(error)
      showAppMessage(t('Image'), t('This image couldn’t be added. Its format may not be supported.'))
    }
  }
}

// The right-click menu's items for a picture, the same everywhere (notes, Board, image viewer,
// Mail, game covers): Copy image, and Save image… (PC only) where asked. Grayed while the
// picture is still downloading (no src yet).
export function imageMenuItems(src: string, { save = false } = {}): MenuItem[] {
  const waiting = src ? undefined : t('Still downloading')
  const items: MenuItem[] = [{ label: t('Copy image'), icon: Copy, disabled: !src, hint: waiting, onClick: () => copyImage(src) }]
  if (save && isPcApp()) items.push({ label: t('Save image…'), icon: Download, disabled: !src, hint: waiting, onClick: () => saveImage(src) })
  return items
}

const MIN_SIZE = 10 // % of the note width: smaller can't be grabbed again

// The corner square that resizes a note picture with the mouse (index.css shows it only with a
// mouse, while the mouse is on the picture or it's selected). While dragging, only the box
// changes and its size shows in a tag; letting go saves it once (one undo step). Dragged to the
// note's width or the picture's real size, it goes back to "Full width" (no size saved).
type Attrs = Record<string, number | null>
function addResizeHandle(box: HTMLElement, attrs: () => Attrs, showSize: (attrs: Attrs) => void,
  save: (size: number | null) => void, editable: () => boolean) {
  const handle = document.createElement('span')
  handle.className = 'note-image-handle'
  const tag = document.createElement('span')
  tag.className = 'note-image-size'
  box.append(handle, tag)
  handle.addEventListener('dragstart', (e) => e.preventDefault())
  handle.addEventListener('click', (e) => e.preventDefault())

  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !editable()) return
    const room = imageRoom(box)
    if (room <= 0) return
    e.preventDefault()
    const zoom = currentZoom() // the mouse moves in screen pixels, the box is in the page's
    const startX = e.clientX
    const startWidth = box.offsetWidth
    const real = attrs().width
    const max = Math.min(room, real ?? room)
    const min = Math.min(max, (room * MIN_SIZE) / 100)
    let size = attrs().size ?? null
    handle.setPointerCapture(e.pointerId)
    box.classList.add('resizing')

    const move = (ev: PointerEvent) => {
      const width = Math.min(max, Math.max(min, startWidth + (ev.clientX - startX) / zoom))
      size = width >= max - 0.5 ? null : Math.round((width / room) * 100)
      showSize({ ...attrs(), size })
      tag.textContent = percentText(Math.round(((size === null ? max : width) / room) * 100))
    }
    move(e)
    const end = () => {
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('lostpointercapture', end)
      box.classList.remove('resizing')
      if (size !== (attrs().size ?? null)) save(size)
      else showSize(attrs())
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('lostpointercapture', end)
  })
}

// The room the note gives a picture (box: its .note-image), in the page's pixels: where it sits
// (the note, a section…) less its padding. Its size is a share of this.
function imageRoom(box: HTMLElement) {
  const parent = box.parentElement
  if (!parent) return 0
  const style = getComputedStyle(parent)
  return parent.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
}

// A right-clicked picture (box: its .note-image): its place in the note and which picture it is
export type ImageSpot = { pos: number; id: string | null }
export function imageSpot(editor: Editor, box: Element): ImageSpot {
  const pos = editor.view.posAtDOM(box, 0)
  return { pos, id: editor.state.doc.nodeAt(pos)?.attrs.id ?? null }
}

// The picture a menu was opened on, if it's still at its place. A sync meanwhile can move the
// note's content and put another picture (or none) there: its menu must not act on that one.
export function imageAt(editor: Editor, { pos, id }: ImageSpot) {
  const node = editor.state.doc.nodeAt(pos)
  return node?.type.name === 'image' && node.attrs.id === id ? node : null
}

// "Size ›" in a note picture's menu (spot: the picture, box: its .note-image): a share
// of the note width. Sizes that would be past the picture's real size show the same as Full
// width, so they're grayed. Grayed in a note that can't be edited.
export function imageSizeItem(editor: Editor, spot: ImageSpot, box: HTMLElement): MenuItem {
  const node = imageAt(editor, spot)
  const width: number | null = node?.attrs.width ?? null
  const room = imageRoom(box)
  const set = (size: number | null) => {
    const now = imageAt(editor, spot)
    if (!now) return // the note changed meanwhile (e.g. sync)
    editor.chain().focus().command(({ tr }) => !!tr.setNodeMarkup(spot.pos, undefined, { ...now.attrs, size })).run()
  }
  const choice = (label: string, size: number | null): MenuItem => {
    const tooBig = size !== null && !!width && room > 0 && (room * size) / 100 >= width
    return {
      label,
      checked: (node?.attrs.size ?? null) === size,
      disabled: tooBig,
      hint: tooBig ? t('Already at its real size') : undefined,
      onClick: () => set(size),
    }
  }
  return {
    label: t('Size'),
    icon: Scaling,
    disabled: !node || !editor.isEditable,
    submenu: {
      title: t('Size'),
      items: [
        choice(t('Small ({n}%)', { n: 25 }), 25),
        choice(t('Medium ({n}%)', { n: 50 }), 50),
        choice(t('Large ({n}%)', { n: 75 }), 75),
        choice(t('Full width'), null),
      ],
    },
  }
}

// An image's file, as the page would get it. Most web pictures (in emails) refuse to be read by
// the page: the PC app downloads those itself (lib.rs, download_image). Like there, an error
// page (404…) or something that isn't a picture is refused, not saved as the image.
async function imageBlob(src: string): Promise<Blob> {
  try {
    const response = await fetch(src)
    if (!response.ok) throw new Error(`Image not found (${response.status})`) // i18n-ok: only logged
    const blob = await response.blob()
    if (blob.type && !blob.type.startsWith('image/')) throw new Error(`Not a picture (${blob.type})`) // i18n-ok: only logged
    return blob
  } catch (error) {
    if (!isPcApp() || !/^https?:/i.test(src)) throw error
    const picture = await invoke<{ type: string; data: string }>('download_image', { url: src })
    return new Blob([fromBase64(picture.data)], { type: picture.type })
  }
}

// The file name at the end of a web address ("my%20cat.png" → "my cat.png"). A stray % that
// isn't a real code ("50%off.png") can't be decoded: the name is then kept as written.
function fileNameOf(src: string) {
  if (!/^https?:/.test(src)) return ''
  let name = ''
  try {
    name = new URL(src).pathname.split('/').pop() ?? ''
    return decodeURIComponent(name)
  } catch {
    return name
  }
}

// "Save as" window for an image (the one mail attachments use), named after its address when it
// has one, else "image.png" (.jpg…)
async function saveImage(src: string) {
  try {
    const blob = await imageBlob(src)
    const ext = blob.type.split('/')[1]?.replace('jpeg', 'jpg').replace(/\+.*/, '') || 'png' // i18n-ok
    const named = fileNameOf(src)
    const name = /\.\w{2,4}$/.test(named) ? named : `image.${ext}` // i18n-ok
    const data = toBase64(new Uint8Array(await blob.arrayBuffer())).replace(/\+/g, '-').replace(/\//g, '_')
    await invoke('save_attachment', { name, data })
  } catch (error) {
    console.error(error)
    showAppMessage(t('Image'), t('This image couldn’t be saved.'))
  }
}

// Puts an image on the clipboard. Clipboards only take PNG, so other formats are redrawn as
// PNG first. The PNG is handed over as a promise: browsers only allow writing right after
// the click, so nothing may be awaited before write().
export async function copyImage(src: string) {
  const png = (async () => {
    const blob = await imageBlob(src)
    if (blob.type === 'image/png') return blob
    const bitmap = await createImageBitmap(blob)
    const canvas = document.createElement('canvas')
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0)
    bitmap.close()
    return new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG failed'))), 'image/png'), // i18n-ok
    )
  })()
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })])
  } catch (error) {
    console.error(error)
    showAppMessage(t('Image'), t('This image couldn’t be copied.'))
  }
}

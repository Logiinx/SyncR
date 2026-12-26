import 'fake-indexeddb/auto'
import { describe, expect, it, vi } from 'vitest'
import { getSchema, getText, getTextSerializersFromSchema, type JSONContent } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { EditorState, TextSelection, type Plugin, type Transaction } from '@tiptap/pm/state'
import { Slice } from '@tiptap/pm/model'
import { diffNotes } from '../src/noteDiff'

// The card of a video's moments (momentsCard.ts)

vi.mock('../src/i18n', () => ({
  t: (text: string) => text, textKey: (text: string) => text, plural: (_: number, one: string) => one,
  currentLanguage: () => 'en', locale: () => 'en', decimal: String, compactNumber: String, percentText: String,
}))
vi.mock('../src/autoSync', () => ({ syncSoon: () => {} }))
vi.mock('../src/videoPlayer', () => ({ momentLink: () => '' }))
vi.mock('../src/videoLinks', () => ({ openLinkOrPlay: () => {}, playsHere: () => false }))
vi.mock('../src/image', () => ({ copyImage: () => {}, showAttachment: () => () => {} }))
vi.mock('../src/links', () => ({ openLink: () => {} }))
vi.stubGlobal('window', new EventTarget())

const { inMoment, isBlank, momentsText, VideoMoment, VideoMoments } = await import('../src/momentsCard')
const { imageIds } = await import('../src/db')

const p = (text = ''): JSONContent => (text ? { type: 'paragraph', content: [{ type: 'text', text }] } : { type: 'paragraph' })
const moment = (at: number, image: string | null, ...lines: string[]): JSONContent => ({ type: 'videoMoment', attrs: { at, image, picture: null }, content: lines.map(p) })
const card = (...content: JSONContent[]): JSONContent => ({
  type: 'videoMoments',
  attrs: { video: 'twitch-1', title: 'A stream | !sub', channel: 'Someone', published: 0 },
  content,
})
const doc = (...content: JSONContent[]): JSONContent => ({ type: 'doc', content })
const note = doc(p('Before'), card(moment(75, 'a', 'one', 'two'), moment(3700, 'b', '')), p('After'))

const schema = getSchema([StarterKit, VideoMoments, VideoMoment])
const textSerializers = getTextSerializersFromSchema(schema)

describe('a video’s moments', () => {
  it('come back from a saved note as they were', () => {
    const node = schema.nodeFromJSON(note)
    node.check()
    expect(node.toJSON().content[1].content[0].attrs).toEqual({ at: 75, image: 'a', picture: null })
    expect(node.toJSON().content[1].attrs).toEqual(card().attrs)
  })

  it('keep their pictures from being cleaned up as unused', () => {
    expect(imageIds(note)).toEqual(['a', 'b'])
  })

  it('read as text: the video, then each time with its words', () => {
    const text = 'A stream · Someone\n1:15 one\ntwo\n1:01:40'
    expect(momentsText(note.content![1])).toBe(text)
    expect(getText(schema.nodeFromJSON(note), { blockSeparator: '\n', textSerializers })).toBe(`Before\n${text}\nAfter`)
  })

  it('know when the cursor is in their words, not beside or across two', () => {
    const state = EditorState.create({ schema, doc: schema.nodeFromJSON(note) })
    const spots: Record<string, number> = {}
    state.doc.descendants((node, pos) => void (node.isTextblock && (spots[node.textContent] = pos + 1)))
    const at = (from: string, to = from) => inMoment(state.apply(state.tr.setSelection(TextSelection.create(state.doc, spots[from], spots[to]))))
    expect([at('one'), at('one', 'two'), at('Before'), at('Before', 'one'), at('one', '')]).toEqual([true, true, false, false, false])
  })

  it('without words, a card still has something in it', () => {
    const blank = (...content: JSONContent[]) => isBlank(schema.nodeFromJSON(doc(...content)))
    expect([blank(card(moment(75, null, ''))), blank(p(), card(moment(75, 'a', '')))]).toEqual([false, false])
    expect([blank(p()), blank(p(), p()), blank(p('x'))]).toEqual([true, true, false])
  })

  it('stay in one card whatever is pasted in their words', () => {
    const [plugin] = VideoMoments.config.addProseMirrorPlugins!.call({} as never) as Plugin[]
    const start = doc(card(moment(75, 'a', 'one'), moment(90, 'b', 'two')), p('After'))
    // Between "on" and "e"
    const paste = (...content: JSONContent[]) => {
      let state = EditorState.create({ schema, doc: schema.nodeFromJSON(start) })
      state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 5)))
      const view = { state, dispatch: (tr: Transaction) => void (state = state.apply(tr)) }
      const handled = plugin.props.handlePaste!.call(plugin, view as never, null as never, new Slice(schema.nodeFromJSON(doc(...content)).content, 0, 0))
      state.doc.check()
      return [handled, state.doc.toJSON().content]
    }
    const rule = { type: 'horizontalRule' }
    const list = { type: 'bulletList', content: [{ type: 'listItem', content: [p('x')] }, { type: 'listItem', content: [p('y')] }] }
    const [, two] = start.content![0].content!
    expect(paste(rule)).toEqual([true, [start.content![0], rule, p('After')]])
    expect(paste(list, rule)).toEqual([true, [card(moment(75, 'a', 'onx', 'ye'), two), rule, p('After')]])
    expect(paste(p('plain'))[0]).toBe(false) // the editor's own way
  })

  it('compare moment by moment', () => {
    const later = doc(p('Before'), card(moment(75, 'a', 'one', 'two'), moment(90, 'c', 'new'), moment(3700, 'b', '')), p('After'))
    expect(diffNotes(note, later).filter((row) => row.op !== 'same').map((row) => row.op !== 'changed' && [row.op, row.line.kind])).toEqual([['added', 'moment'], ['added', 'paragraph']])
    const picture = doc(p('Before'), card(moment(75, 'z', 'one', 'two'), moment(3700, 'b', '')), p('After'))
    expect(diffNotes(note, picture).filter((row) => row.op !== 'same')).toHaveLength(1)
  })
})

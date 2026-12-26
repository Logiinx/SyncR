import 'fake-indexeddb/auto'
import { describe, expect, it, vi } from 'vitest'
import { getSchema, getText, getTextSerializersFromSchema, type JSONContent } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { EditorState, TextSelection } from '@tiptap/pm/state'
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

const { inMoment, momentsText, VideoMoment, VideoMoments } = await import('../src/momentsCard')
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

  it('compare moment by moment', () => {
    const later = doc(p('Before'), card(moment(75, 'a', 'one', 'two'), moment(90, 'c', 'new'), moment(3700, 'b', '')), p('After'))
    expect(diffNotes(note, later).filter((row) => row.op !== 'same').map((row) => row.op !== 'changed' && [row.op, row.line.kind])).toEqual([['added', 'moment'], ['added', 'paragraph']])
    const picture = doc(p('Before'), card(moment(75, 'z', 'one', 'two'), moment(3700, 'b', '')), p('After'))
    expect(diffNotes(note, picture).filter((row) => row.op !== 'same')).toHaveLength(1)
  })
})

import { describe, expect, it } from 'vitest'

import type { IndexFolder } from '@/api/mail.ts'

import { filterTree, indexContainers, indexTree, matchingSwitchable, switchableUnder, tickState, type IndexNode } from './index-tree.ts'

function folder(path: string, fields: Partial<IndexFolder> = {}): IndexFolder {
  return {
    path,
    delimiter: '.',
    role: null,
    indexed_as: 'folder',
    enabled: false,
    total: 0,
    state: null,
    error: null,
    indexed: null,
    unread: null,
    oldest_indexed: null,
    last_synced_at: null,
    ...fields,
  }
}

function nth(nodes: readonly IndexNode[], index: number): IndexNode {
  const node = nodes[index]
  if (node === undefined) {
    throw new Error(`no node ${String(index)}`)
  }
  return node
}

function paths(nodes: readonly IndexNode[]): unknown[] {
  return nodes.map((node) => (node.children.length === 0 ? node.path : [node.path, paths(node.children)]))
}

describe('indexTree', () => {
  it('nests the folders on their delimiter, roles first, adding the levels the server did not list', () => {
    const tree = indexTree([folder('Work.Done'), folder('Archive'), folder('INBOX', { role: 'inbox', delimiter: null }), folder('Work')], false)
    expect(paths(tree)).toEqual(['INBOX', 'Archive', ['Work', ['Work.Done']]])
    expect(paths(indexTree([folder('Lists.News')], false))).toEqual([['Lists', ['Lists.News']]])
    expect(indexTree([folder('Lists.News')], false)[0]?.folder).toBeNull()
  })
})

describe("Gmail's system container", () => {
  const folders = [
    folder('INBOX', { role: 'inbox', delimiter: '/' }),
    folder('[Gmail]/All Mail', { role: 'all', delimiter: '/' }),
    folder('[Gmail]/Sent Mail', { role: 'sent', delimiter: '/' }),
    folder('[Gmail]/Spam', { role: 'junk', delimiter: '/' }),
  ]

  it('is left out on Gmail, its folders at the top level', () => {
    expect(paths(indexTree(folders, true))).toEqual(['INBOX', '[Gmail]/Sent Mail', '[Gmail]/Spam', '[Gmail]/All Mail'])
    expect(indexContainers(folders, true)).toEqual(['[Gmail]'])
  })

  it('is left out on Gmail without All Mail too, kept on any other server', () => {
    const hidden = folders.filter((each) => each.role !== 'all')
    expect(paths(indexTree(hidden, true))).toEqual(['INBOX', '[Gmail]/Sent Mail', '[Gmail]/Spam'])
    expect(paths(indexTree(folders, false))).toEqual(['INBOX', ['[Gmail]', ['[Gmail]/Sent Mail', '[Gmail]/Spam', '[Gmail]/All Mail']]])
    expect(indexContainers(folders, false)).toEqual([])
  })
})

describe('tickState', () => {
  it('is on, off or mixed from the switchable folders at and under a level, null without any', () => {
    const node = nth(indexTree([folder('Work', { enabled: true }), folder('Work.Done'), folder('Work.Live', { indexed_as: 'live' })], false), 0)
    expect(tickState(node)).toBe('mixed')
    expect(switchableUnder(node).map((each) => each.path)).toEqual(['Work', 'Work.Done'])
    expect(tickState(nth(node.children, 0))).toBe('off')
    expect(tickState(nth(node.children, 1))).toBeNull()
    expect(tickState(nth(indexTree([folder('A', { enabled: true }), folder('A.B', { enabled: true })], false), 0))).toBe('on')
  })
})

describe('filterTree', () => {
  it('keeps the levels matching, in any case, and those above them', () => {
    const tree = indexTree([folder('INBOX'), folder('Work'), folder('Work.Alpha'), folder('Work.Beta')], false)
    expect(paths(filterTree(tree, 'ALP'))).toEqual([['Work', ['Work.Alpha']]])
    expect(paths(filterTree(tree, '  '))).toEqual(paths(tree))
    expect(filterTree(tree, 'zzz')).toEqual([])
    expect(matchingSwitchable(filterTree(tree, 'alp'), 'alp').map((each) => each.path)).toEqual(['Work.Alpha'])
  })
})

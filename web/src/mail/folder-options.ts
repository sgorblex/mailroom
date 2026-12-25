import type { ReactNode } from 'react'

import { shownPath } from './folder-tree.ts'

/**
 * What a `FolderSearch` offers: a folder's name, and where it is (its parent's path) when nested;
 * or, with `opens`, a row that opens or closes the folders under it.
 */
export interface FolderOption {
  /** Tells the options apart: a folder's path, with its account's id where there are several. */
  id: string
  label: string
  /** The folders it is under, shown smaller after it and searched too. */
  within?: string
  /** Shown on hover: the full path. */
  title?: string
  /** The account it is in, where that is not the one at hand: searched too, and shown with the results. */
  account?: string
  /** What choosing it does, for screen readers, where it is not a folder but a row over some (`mark` drawn before its name). */
  opens?: { hint: string; mark: ReactNode }
  /** Drawn over it while nothing is searched: what the options from it on are. */
  heading?: ReactNode
}

/** Whether `option` matches every word of `query`, by its name, where it is, its path or its account, case left aside. */
export function matchesFolder(option: FolderOption, query: string): boolean {
  const text = `${option.label} ${option.within ?? ''} ${option.title ?? option.id} ${option.account ?? ''}`.toLocaleLowerCase()
  return query
    .toLocaleLowerCase()
    .split(/\s+/)
    .filter((word) => word !== '')
    .every((word) => text.includes(word))
}

/**
 * The option for the folder at `path`: `named` (a role's name, Trash) or else its last segment as
 * the trees show it (without a system container, `containers`), under the folders above it.
 */
export function folderOption(
  path: string,
  delimiter: string | null,
  named: string | null,
  containers: readonly string[] = [],
): FolderOption {
  const shown = shownPath(path, delimiter, containers)
  const segments = delimiter === null || delimiter === '' ? [shown] : shown.split(delimiter)
  const leaf = segments.at(-1) ?? shown
  const within = segments.slice(0, -1).join(' / ')
  return { id: path, label: named ?? leaf, title: path, ...(within === '' ? {} : { within }) }
}

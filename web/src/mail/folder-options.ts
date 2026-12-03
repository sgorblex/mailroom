import { shownPath } from './folder-tree.ts'

/** A folder a `FolderSearch` offers: its name, and where it is (its parent's path) when nested. */
export interface FolderOption {
  /** Tells the options apart: a folder's path. */
  id: string
  label: string
  /** The folders it is under, shown smaller after it and searched too. */
  within?: string
  /** Shown on hover: the full path. */
  title?: string
}

/** Whether `option` matches every word of `query`, by its name, where it is or its path, case left aside. */
export function matchesFolder(option: FolderOption, query: string): boolean {
  const text = `${option.label} ${option.within ?? ''} ${option.id}`.toLocaleLowerCase()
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

import type { TFunction } from 'i18next'

import type { ToolGroup } from '@/api/oauth.ts'

/** The groups offered checked. */
export function defaultChoice(groups: readonly ToolGroup[]): string[] {
  return groups.filter((group) => group.default).map((group) => group.name)
}

/**
 * `chosen` with `name` checked or not. Unchecking a group unchecks those that require it, which
 * cannot be approved without it.
 */
export function toggledChoice(
  groups: readonly ToolGroup[],
  chosen: readonly string[],
  name: string,
  checked: boolean,
): string[] {
  if (checked) {
    return groups.map((group) => group.name).filter((each) => each === name || chosen.includes(each))
  }
  const dropped = new Set([name])
  for (const group of groups) {
    if (group.requires.some((required) => dropped.has(required))) {
      dropped.add(group.name)
    }
  }
  return chosen.filter((each) => !dropped.has(each))
}

/** The groups offered together: those that only read, those that change things, and those that ask first. */
export type GroupSection = 'reading' | 'changes' | 'one_by_one'

/** A group's section. One not offered checked is ticked by itself alone: no "all" box covers it. */
export function sectionOf(group: ToolGroup): GroupSection {
  if (!group.default) {
    return 'one_by_one'
  }
  return group.reads_only ? 'reading' : 'changes'
}

/** What the "all" box of a section ticks: its groups that can be approved. */
export function sectionNames(groups: readonly ToolGroup[], section: GroupSection): string[] {
  const approvable = everyApprovable(groups)
  return groups
    .filter((group) => sectionOf(group) === section && approvable.includes(group.name))
    .map((group) => group.name)
}

/**
 * `chosen` with a whole section checked or not. Checking it checks what its groups require;
 * unchecking it unchecks those that require one of them, as one by one.
 */
export function toggledSection(
  groups: readonly ToolGroup[],
  chosen: readonly string[],
  section: GroupSection,
  checked: boolean,
): string[] {
  const names = sectionNames(groups, section)
  if (!checked) {
    return names.reduce<string[]>((left, name) => toggledChoice(groups, left, name, false), [...chosen])
  }
  const wanted = new Set([...chosen, ...names])
  // A set visits what is added while it is walked, so what a required group requires is added too.
  for (const name of wanted) {
    for (const required of groups.find((group) => group.name === name)?.requires ?? []) {
      wanted.add(required)
    }
  }
  return groups.map((group) => group.name).filter((name) => wanted.has(name))
}

/** A group's name in the user's language; its own name when there is no translation. */
export function groupLabel(t: TFunction, name: string): string {
  return t(`toolGroups.${name}.label`, { defaultValue: name })
}

/** Every served group whose requirements are served too: what Approve all asks for. */
export function everyApprovable(served: readonly ToolGroup[]): string[] {
  let names = served.map((group) => group.name)
  for (;;) {
    const kept = served
      .filter((group) => names.includes(group.name))
      .filter((group) => group.requires.every((required) => names.includes(required)))
      .map((group) => group.name)
    if (kept.length === names.length) {
      return kept
    }
    names = kept
  }
}

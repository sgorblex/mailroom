import { useAppearance } from '@/auth/auth-context.ts'

/** Whether the shortcuts of one character alone work: the user's choice, as WCAG 2.1.4 asks (speech input types letters). */
export function useSingleKeys(): boolean {
  return useAppearance().appearance.single_key_shortcuts
}

/** The name of a single-key shortcut where a control shows it; none while the user has them off. */
export function useKeyName(): (key: string | undefined) => string | undefined {
  const on = useSingleKeys()
  return (key) => (on ? key : undefined)
}

/** A control's title: its name, and its key when it has one. */
export function titleWithKey(label: string, key: string | undefined): string {
  return key === undefined ? label : `${label} (${key})`
}

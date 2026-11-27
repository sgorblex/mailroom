import type { SettingsCategory } from './registry.ts'

/** Where each group of the old Profile (`/profile#<group>`) went. */
const PROFILE_GROUPS: Partial<Record<string, SettingsCategory>> = {
  account: 'security',
  appearance: 'appearance',
  mail: 'reading',
  sending: 'writing',
  apps: 'apps',
}

/**
 * Where an old Profile link opens: its group's category; Security, with the linked sign-ins, for
 * a sign-in link coming back with why it failed (`sso_error`); else the settings themselves.
 */
export function profileCategory(hash: string, ssoError: boolean): SettingsCategory | null {
  return PROFILE_GROUPS[hash] ?? (hash === '' && ssoError ? 'security' : null)
}

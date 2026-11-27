import type { Feature } from '@/api/auth.ts'

/** The Profile's groups of sections, in page order; each id is also its anchor (`/profile#mail`). */
export type ProfileGroupId = 'account' | 'appearance' | 'mail' | 'sending' | 'apps'

/**
 * The groups the Profile shows on an instance with `features`: Mail with the mail client, Sending
 * where the app reads or sends mail at all, Apps where there is any to connect.
 */
export function profileGroups(features: ReadonlySet<Feature>): ProfileGroupId[] {
  const mail = features.has('mail')
  const mcp = features.has('mcp')
  const groups: (ProfileGroupId | false)[] = [
    'account',
    'appearance',
    mail && 'mail',
    (mail || mcp) && 'sending',
    (mail || mcp || features.has('filters')) && 'apps',
  ]
  return groups.filter((group) => group !== false)
}

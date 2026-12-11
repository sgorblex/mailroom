/** The admin area's tabs, in order; each one's name and search words are under `admin` in `common`. */
export const ADMIN_TABS = [
  { id: 'users', to: '/admin/users' },
  { id: 'health', to: '/admin/health' },
  { id: 'settings', to: '/admin/settings' },
] as const

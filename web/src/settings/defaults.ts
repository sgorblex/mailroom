import type { ImagesOnArrival, NotificationAction } from '@/api/auth.ts'

/**
 * The defaults of the settings the API gives no defaults for, as the backend has them: the user's
 * columns (`backend/mailroom/models/user.py`), an account's Run filters (`models/account.py`), a
 * push device's (`models/push.py`) and a vacation reply's (off until written). Change one here
 * with its column. The others come from where the app already reads them: the look from
 * `DEFAULT_APPEARANCE`, the Handled mark from `DEFAULT_HANDLED`, the folders that notify from
 * `DEFAULT_NOTIFYING`, the mail limits and the instance settings from the API
 * (`/me/limits/defaults`, `/admin/settings/defaults`).
 */
export const SETTING_DEFAULTS: Readonly<{
  undo_send_seconds: number
  notification_actions: readonly NotificationAction[]
  conversations: boolean
  mark_read_subfolders: boolean
  image_proxy: boolean
  images_on_arrival: ImagesOnArrival
  run_filters: boolean
  hide_content: boolean
  vacation_reply: boolean
  learn_from_triage: boolean
  learn_from_agents: boolean
}> = {
  undo_send_seconds: 10,
  notification_actions: ['archive', 'read'],
  conversations: true,
  mark_read_subfolders: true,
  image_proxy: true,
  images_on_arrival: 'trusted',
  run_filters: false,
  hide_content: false,
  vacation_reply: false,
  learn_from_triage: true,
  learn_from_agents: false,
}

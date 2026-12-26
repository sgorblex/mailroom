import type { TFunction } from 'i18next'

import { apiErrorMessage, ApiRequestError } from '@/api/http.ts'

import { PushError } from './push.ts'

/** Why turning push on in this browser (`wanted`), or off, failed, in the user's words. */
export function pushFailure(t: TFunction, error: unknown, wanted: boolean): string {
  if (error instanceof PushError) {
    switch (error.reason) {
      case 'denied':
        return t('pushSettings.blocked')
      case 'unsupported':
        return t('pushSettings.unsupported')
      case 'unavailable':
        return t('pushSettings.unavailable')
      case 'no_service_worker':
        return t('pushSettings.noServiceWorker')
    }
  }
  if (error instanceof DOMException) {
    return t('pushSettings.subscribeFailed')
  }
  if (error instanceof ApiRequestError) {
    switch (error.code) {
      case 'push_service_unknown':
        return t('pushSettings.refusedService')
      case 'push_endpoint_invalid':
      case 'push_endpoint_private':
      case 'push_keys_invalid':
        return t('pushSettings.refusedSubscription')
      case 'too_many_push_devices':
        return t('pushSettings.tooMany')
      case 'secrets_key_missing':
        return t('pushSettings.unavailable')
    }
  }
  return apiErrorMessage(error, t(wanted ? 'pushSettings.onFailed' : 'pushSettings.offFailed'))
}

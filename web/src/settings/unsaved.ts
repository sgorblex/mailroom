import { createContext, use, useEffect, useRef } from 'react'

/** What in a form says its save failed: an error it shows, or a field it marks invalid. */
const FAILED = '[role="alert"], [aria-invalid="true"]'

/**
 * What the settings hold that is not saved yet: each form the user changed a field of and has not
 * submitted since, or whose submission shows it failed (left out once it is gone from the page: a
 * Cancel closed it), and what a section holds itself outside a form (`useUnsaved`).
 */
export class UnsavedChanges {
  private readonly forms = new Set<HTMLFormElement>()
  /** Forms submitted since their last change: unsaved again while they show a failure. */
  private readonly submitted = new Set<HTMLFormElement>()
  private readonly held = new Set<object>()

  /** Follows the forms inside `container`; the returned function stops. */
  watch(container: HTMLElement): () => void {
    const edited = (event: Event): void => {
      const form = event.target instanceof Element ? event.target.closest('form') : null
      if (form !== null) {
        this.forms.add(form)
        this.submitted.delete(form)
      }
    }
    const submitted = (event: Event): void => {
      if (event.target instanceof HTMLFormElement && this.forms.delete(event.target)) {
        this.submitted.add(event.target)
      }
    }
    const reset = (event: Event): void => {
      if (event.target instanceof HTMLFormElement) {
        this.forms.delete(event.target)
        this.submitted.delete(event.target)
      }
    }
    container.addEventListener('input', edited)
    container.addEventListener('change', edited)
    container.addEventListener('submit', submitted)
    container.addEventListener('reset', reset)
    return () => {
      container.removeEventListener('input', edited)
      container.removeEventListener('change', edited)
      container.removeEventListener('submit', submitted)
      container.removeEventListener('reset', reset)
    }
  }

  hold(key: object, unsaved: boolean): void {
    if (unsaved) {
      this.held.add(key)
    } else {
      this.held.delete(key)
    }
  }

  /** Whether anything on the page is unsaved now. */
  any(): boolean {
    for (const set of [this.forms, this.submitted]) {
      for (const form of set) {
        if (!form.isConnected) {
          set.delete(form)
        }
      }
    }
    const failed = [...this.submitted].some((form) => form.querySelector(FAILED) !== null)
    return this.forms.size > 0 || failed || this.held.size > 0
  }

  /** Forgets it all: the user chose to leave without saving. */
  drop(): void {
    this.forms.clear()
    this.submitted.clear()
    this.held.clear()
  }
}

export const UnsavedContext = createContext<UnsavedChanges | null>(null)

/** Tells the settings page the caller holds changes not saved yet, while `unsaved`. */
export function useUnsaved(unsaved: boolean): void {
  const changes = use(UnsavedContext)
  const key = useRef({})
  useEffect(() => {
    const held = key.current
    changes?.hold(held, unsaved)
    return () => {
      changes?.hold(held, false)
    }
  }, [changes, unsaved])
}

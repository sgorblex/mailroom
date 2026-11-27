import { useCallback, useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Command } from 'lucide-react'

import { Button } from '@/components/ui/button.tsx'
import { isTyping } from '@/lib/typing.ts'
import { cn } from '@/lib/utils.ts'

import { PaletteContext, paletteEntries, usePalette, type Palette } from './palette-context.ts'

type PaletteModule = typeof import('./command-palette.tsx')

/** The palette's own chunk, kept once loaded so that it opens at once afterwards. */
let loaded: PaletteModule | null = null
function loadPalette(): Promise<PaletteModule> {
  return import('./command-palette.tsx').then((module) => (loaded = module))
}

/** What the palette's Sign out does, and why it cannot now (its request is out). */
export interface SignOutEntry {
  run: () => void
  disabledReason: string | null
}

/**
 * The command palette of every page: Ctrl/⌘+K, or a `PaletteButton`, opens and closes it. It
 * offers the app's own entries (pages, rule sets, the look, Sign out) and those the page shown
 * gives it (`usePaletteItems`); its code loads apart, read ahead once this mounts. A setting it
 * could not save goes to `onFailure`, in the reader's language, and `null` once it opens again;
 * so does its code failing to load when asked for. Each ask loads it again then, and Ctrl/⌘+K is
 * left to the browser while it cannot open.
 */
export function PaletteHost({
  signOut,
  onFailure,
  children,
}: {
  signOut?: SignOutEntry
  onFailure?: (message: string | null) => void
  children: ReactNode
}): ReactElement {
  const [open, setOpen] = useState(false)
  const [entries] = useState(paletteEntries)
  const { t } = useTranslation()
  const [module, setModule] = useState(loaded)
  /** The code could not be loaded the last time it was asked for. */
  const [failed, setFailed] = useState(false)
  const latestFailure = useRef(onFailure)
  useEffect(() => {
    latestFailure.current = onFailure
  })
  /** Loads the code; a failure is said when `asked` (else the next ask tries again). */
  const fetchModule = useCallback(
    (asked: boolean): void => {
      loadPalette().then(setModule, () => {
        setFailed(true)
        setOpen(false)
        if (asked) {
          latestFailure.current?.(t('palette.loadFailed'))
        }
      })
    },
    [t],
  )
  useEffect(() => {
    if (loaded === null) {
      fetchModule(false)
    }
  }, [fetchModule])
  /** Opens or closes the palette; `false` where it cannot open now (its code failed to load, and loads again). */
  const toggle = (openWhenLoaded = true): boolean => {
    onFailure?.(null)
    if (failed) {
      setFailed(false)
      if (openWhenLoaded) {
        setOpen(true)
      }
      fetchModule(true)
      return false
    }
    setOpen((shown) => !shown)
    return true
  }
  // The keys open it only once it can: else the browser's Ctrl/⌘+K, and a fresh try.
  usePaletteShortcut(() => toggle(false))
  const palette: Palette = {
    open,
    toggle: () => {
      toggle()
    },
    entries,
  }
  const CommandPalette = module?.CommandPalette
  return (
    <PaletteContext value={palette}>
      {children}
      {open && CommandPalette !== undefined && (
        <CommandPalette
          entries={entries}
          signOut={signOut}
          onFailure={(message) => {
            onFailure?.(message)
          }}
          onClose={() => {
            setOpen(false)
          }}
        />
      )}
    </PaletteContext>
  )
}

/** Opens the command palette: a header's button, for a pointer or a touch screen. */
export function PaletteButton({ className }: { className?: string }): ReactElement | null {
  const { t } = useTranslation()
  const palette = usePalette()
  if (palette === null) {
    return null
  }
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      aria-label={t('palette.open')}
      aria-keyshortcuts="Control+K Meta+K"
      title={t('palette.openTitle')}
      className={cn('text-muted-foreground hover:text-foreground pointer-coarse:size-11', className)}
      onClick={palette.toggle}
    >
      <Command aria-hidden="true" />
    </Button>
  )
}

/**
 * Ctrl+K, or ⌘+K, calls `onToggle`: a key of its own, as the mail screen's take none with Ctrl or
 * Meta. Not while typing in the composer (its editor's link), nor over another dialog; and the
 * browser keeps the key when `onToggle` says it did nothing (`false`).
 */
function usePaletteShortcut(onToggle: () => boolean): void {
  const latest = useRef(onToggle)
  useEffect(() => {
    latest.current = onToggle
  })
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      const dialog = document.querySelector('dialog[open]')
      if (
        !(event.ctrlKey || event.metaKey) ||
        event.altKey ||
        event.shiftKey ||
        event.key.toLowerCase() !== 'k' ||
        event.repeat ||
        event.defaultPrevented ||
        (isTyping(event.target) && event.target instanceof Element && event.target.closest('[data-composer]') !== null) ||
        (dialog !== null && dialog.querySelector('[data-palette]') === null)
      ) {
        return
      }
      if (latest.current()) {
        event.preventDefault()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [])
}

import { useState, type KeyboardEvent, type MouseEvent } from 'react'

/** The menu button pattern: Enter, Space, ↓ or ↑ open it; `Menu` moves, closes and gives focus back. */
export function useMenuButton(): {
  anchor: HTMLElement | null
  close: () => void
  buttonProps: {
    'aria-haspopup': 'menu'
    'aria-expanded': boolean
    onClick: (event: MouseEvent<HTMLButtonElement>) => void
    onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void
  }
} {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  return {
    anchor,
    close: () => {
      setAnchor(null)
    },
    buttonProps: {
      'aria-haspopup': 'menu',
      'aria-expanded': anchor !== null,
      onClick: (event) => {
        setAnchor(anchor === null ? event.currentTarget : null)
      },
      onKeyDown: (event) => {
        if (anchor === null && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
          event.preventDefault()
          setAnchor(event.currentTarget)
        }
      },
    },
  }
}

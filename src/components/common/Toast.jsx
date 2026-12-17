// Bottom-of-screen notification that dismisses itself.
// Pass `notice` as { id, text, tone: 'success' | 'error' } (change `id` to re-show the same text)
// and onClose() to clear it. Errors stay longer than confirmations.

import { useEffect } from 'react'

const SHOW_MS = { success: 3500, error: 7000 }

export default function Toast({ notice, onClose }) {
  useEffect(() => {
    if (!notice) return undefined
    const timer = setTimeout(onClose, SHOW_MS[notice.tone] || SHOW_MS.success)
    return () => clearTimeout(timer)
  }, [notice, onClose])

  if (!notice) return null
  return (
    <div className="toast-region" role={notice.tone === 'error' ? 'alert' : 'status'} aria-live="polite">
      <div className={`toast toast-${notice.tone || 'success'}`}>
        <span>{notice.text}</span>
        <button type="button" className="toast-close" onClick={onClose} aria-label="Dismiss notification">
          &times;
        </button>
      </div>
    </div>
  )
}

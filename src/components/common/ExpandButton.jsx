// Round chevron toggle for expandable rows/cards.

export default function ExpandButton({ expanded, onClick, label = 'Details' }) {
  return (
    <button
      type="button"
      className={`expand-btn ${expanded ? 'open' : ''}`}
      aria-expanded={expanded}
      aria-label={`${expanded ? 'Hide' : 'Show'} ${label}`}
      onClick={onClick}
    >
      <span aria-hidden="true">&#8964;</span>
    </button>
  )
}

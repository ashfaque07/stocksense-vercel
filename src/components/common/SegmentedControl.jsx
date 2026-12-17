// Compact segmented control (radio-style button group), e.g. timeframe pickers.
// options: [{ value, label, shortLabel?, disabled? }]. shortLabel replaces label on narrow screens.
// Controlled: pass value + onChange(value).

export default function SegmentedControl({ options, value, onChange, label = 'Options', id }) {
  return (
    <div className="segmented" role="group" aria-label={label} id={id}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          className={`segmented-btn ${o.value === value ? 'active' : ''}`}
          aria-pressed={o.value === value}
          disabled={o.disabled}
          onClick={() => onChange(o.value)}
        >
          {o.shortLabel ? (
            <>
              <span className="seg-full">{o.label}</span>
              <span className="seg-short" aria-hidden="true">{o.shortLabel}</span>
            </>
          ) : (
            o.label
          )}
        </button>
      ))}
    </div>
  )
}

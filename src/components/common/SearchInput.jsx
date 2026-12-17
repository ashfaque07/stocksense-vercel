// Search box with a leading icon. Controlled: pass value + onChange(string).

export default function SearchInput({ id, value, onChange, placeholder = 'Search…', label = 'Search' }) {
  return (
    <label className="search-input">
      <span className="search-input-icon" aria-hidden="true">&#128269;</span>
      <input
        id={id}
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={label}
      />
    </label>
  )
}

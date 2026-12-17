// Table footer: "Showing X of Y" summary plus Previous / page numbers / Next.
// Controlled: pass page (1-based), pageSize, total and onPage(n). Reusable for any paged list.

function pageList(page, count) {
  if (count <= 7) return Array.from({ length: count }, (_, i) => i + 1)
  const pages = new Set([1, count, page - 1, page, page + 1])
  const sorted = [...pages].filter((n) => n >= 1 && n <= count).sort((a, b) => a - b)
  const out = []
  sorted.forEach((n, i) => {
    if (i > 0 && n - sorted[i - 1] > 1) out.push('gap-' + n)
    out.push(n)
  })
  return out
}

export default function Pagination({ page, pageSize, total, onPage, noun = 'items', children }) {
  const count = Math.max(1, Math.ceil(total / pageSize))
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1
  const to = Math.min(total, page * pageSize)
  const shown = to - from + (total === 0 ? 0 : 1)

  return (
    <div className="pagination">
      <span className="pagination-summary">
        Showing {shown} of {total} {noun}
      </span>
      <div className="pagination-controls">
        {count > 1 && (
          <nav className="pagination-pages" aria-label="Pagination">
            <button type="button" className="page-btn" onClick={() => onPage(page - 1)} disabled={page <= 1}>
              <span aria-hidden="true">&lsaquo;</span> Previous
            </button>
            {pageList(page, count).map((n) =>
              typeof n === 'string' ? (
                <span key={n} className="page-gap" aria-hidden="true">&hellip;</span>
              ) : (
                <button
                  key={n}
                  type="button"
                  className={`page-btn page-num ${n === page ? 'active' : ''}`}
                  aria-current={n === page ? 'page' : undefined}
                  aria-label={`Page ${n}`}
                  onClick={() => onPage(n)}
                >
                  {n}
                </button>
              )
            )}
            <button type="button" className="page-btn" onClick={() => onPage(page + 1)} disabled={page >= count}>
              Next <span aria-hidden="true">&rsaquo;</span>
            </button>
          </nav>
        )}
        {children}
      </div>
    </div>
  )
}

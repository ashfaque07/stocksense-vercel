// Titled content card with an optional actions area (search, sort, filters) in its header.

export default function Panel({ title, icon, actions, children, className = '' }) {
  return (
    <section className={`panel ${className}`}>
      {(title || actions) && (
        <div className="panel-head">
          {title && (
            <h2 className="panel-title">
              {icon && <span aria-hidden="true">{icon}</span>} {title}
            </h2>
          )}
          {actions && <div className="panel-actions">{actions}</div>}
        </div>
      )}
      <div className="panel-body">{children}</div>
    </section>
  )
}

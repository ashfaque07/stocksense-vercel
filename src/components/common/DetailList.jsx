// Label/value grid for secondary fields. items: [{ label, value, tone?, wide? }]

export default function DetailList({ items }) {
  return (
    <dl className="detail-list">
      {items.map((it) => (
        <div key={it.label} className={it.wide ? 'wide' : undefined}>
          <dt>{it.label}</dt>
          <dd className={it.tone || ''}>{it.value}</dd>
        </div>
      ))}
    </dl>
  )
}

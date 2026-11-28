/** The app mark: a hub with four spokes, same as build/icon.svg. */
export function BrandMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 64 64" aria-hidden="true">
      <g stroke="var(--accent)" strokeWidth="5" strokeLinecap="round">
        <line x1="32" y1="32" x2="12" y2="12" />
        <line x1="32" y1="32" x2="52" y2="12" />
        <line x1="32" y1="32" x2="12" y2="52" />
        <line x1="32" y1="32" x2="52" y2="52" />
      </g>
      <circle cx="12" cy="12" r="7" fill="var(--accent)" />
      <circle cx="52" cy="12" r="7" fill="var(--accent)" />
      <circle cx="12" cy="52" r="7" fill="var(--accent)" />
      <circle cx="52" cy="52" r="7" fill="var(--accent)" />
      <circle cx="32" cy="32" r="10" fill="var(--warn)" />
    </svg>
  );
}

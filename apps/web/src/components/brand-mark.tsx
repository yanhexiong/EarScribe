import type { SVGProps } from 'react';

const wave =
  'M14.5 34 C17.5 34 18.5 22 22 22 C25.5 22 26.5 42 30 42 C33.5 42 34.5 30.5 38 30.5 H44.5';

export function BrandMark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...props} viewBox="0 0 64 64" aria-hidden="true" focusable="false">
      <rect
        x="2"
        y="2"
        width="60"
        height="60"
        rx="16"
        fill="var(--brand-mark-bg)"
        stroke="var(--brand-mark-stroke)"
        strokeOpacity=".22"
        strokeWidth="1.5"
      />
      <path
        d={wave}
        fill="none"
        stroke="var(--brand-mark-fg)"
        strokeWidth="4.4"
        strokeLinecap="round"
      />
      <circle cx="49.5" cy="30.5" r="2.4" fill="var(--brand-mark-fg)" opacity=".52" />
      <line
        x1="37"
        y1="40.5"
        x2="49.5"
        y2="40.5"
        stroke="var(--brand-mark-fg)"
        strokeWidth="4"
        strokeLinecap="round"
        opacity=".42"
      />
    </svg>
  );
}

export function syncPaletteFavicon() {
  const link = document.querySelector<HTMLLinkElement>('link[rel="icon"][type="image/svg+xml"]');
  if (!link) return;

  const properties = ['--brand-mark-bg', '--brand-mark-fg', '--brand-mark-stroke'];
  const rootStyle = getComputedStyle(document.documentElement);
  if (properties.some((property) => !rootStyle.getPropertyValue(property).trim())) return;

  // Resolve CSS colors before embedding them in an SVG with its own style scope.
  const probe = document.createElement('span');
  probe.hidden = true;
  document.body.append(probe);
  const [bg, fg, stroke] = properties.map((property) => {
    probe.style.color = `var(${property})`;
    return getComputedStyle(probe).color;
  });
  probe.remove();

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64">
    <rect x="2" y="2" width="60" height="60" rx="16" fill="${bg}" stroke="${stroke}" stroke-opacity=".22" stroke-width="1.5"/>
    <path d="${wave}" fill="none" stroke="${fg}" stroke-width="4.4" stroke-linecap="round"/>
    <circle cx="49.5" cy="30.5" r="2.4" fill="${fg}" opacity=".52"/>
    <line x1="37" y1="40.5" x2="49.5" y2="40.5" stroke="${fg}" stroke-width="4" stroke-linecap="round" opacity=".42"/>
  </svg>`;
  const href = `data:image/svg+xml,${encodeURIComponent(svg)}`;
  if (link.getAttribute('href') !== href) link.href = href;
}

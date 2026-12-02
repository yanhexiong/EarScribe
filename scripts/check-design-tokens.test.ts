import { describe, expect, it } from 'vitest';
import { findDesignTokenViolations } from './check-design-tokens.mjs';

describe('design token boundary', () => {
  it('permits hardcoded theme values only in the root block', () => {
    expect(
      findDesignTokenViolations(
        'apps/web/src/styles.css',
        ':root { --paper: #f2f4f1; --radius-sm: 8px; --radius-md: 12px; --radius-lg: 16px; } .page { color: var(--ink); }',
      ),
    ).toEqual([]);
  });

  it('does not exempt a nested root declaration', () => {
    expect(
      findDesignTokenViolations(
        'apps/web/src/styles.css',
        '@media (min-width: 600px) { :root { color: #abc; } }',
      ),
    ).toHaveLength(1);
  });

  it('checks declarations nested in at-rules and rejects fixed font, hex, and radius values', () => {
    const errors = findDesignTokenViolations(
      'apps/web/src/page.css',
      '@media (min-width: 1000px) { .page { font-size: 11px; color: #abc; border-radius: 3px 7px; } }',
    );
    expect(errors).toHaveLength(3);
    expect(errors.join('\n')).toContain('font-size token');
    expect(errors.join('\n')).toContain('hex color');
    expect(errors.join('\n')).toContain('3px, 7px');
  });

  it('ignores comments and quoted text while checking allowed radius values', () => {
    expect(
      findDesignTokenViolations(
        'apps/web/src/page.css',
        '.page { content: "font-size: 11px; color: #abc"; /* border-radius: 3px; */ border-radius: var(--radius-sm) var(--radius-md) var(--radius-lg) var(--radius-pill); }',
      ),
    ).toEqual([]);
  });

  it('keeps escaped quotes, emoji and URL fragments out of declaration matching', () => {
    expect(
      findDesignTokenViolations(
        'apps/web/src/page.css',
        '.page { content: "🌿 text #fff; border-radius: 2px \\" still quoted"; mask: url("#icon"); color: var(--ink); }',
      ),
    ).toEqual([]);
  });

  it('checks gradient and custom property colors, while ignoring URL fragments', () => {
    const violations = findDesignTokenViolations(
      'apps/web/src/page.css',
      '.bad-gradient { background: linear-gradient(#abc, transparent); } .bad-token { --status-color: #123456; } .icon { mask-image: url(#fff); }',
    );
    expect(violations).toHaveLength(2);
    expect(violations.join('\n')).toContain('linear-gradient');
    expect(violations.join('\n')).toContain('--status-color');
  });

  it('rejects embedded pixel or relative font sizes and important flags', () => {
    const violations = findDesignTokenViolations(
      'apps/web/src/page.css',
      '.calc { font-size: clamp(12px, 1.2vw, 15px); } .fraction { font-size: 12.5PX !important; } .relative { font-size: .8em; }',
    );
    expect(violations).toHaveLength(3);
    expect(violations.join('\n')).toContain('clamp');
    expect(violations.join('\n')).toContain('12.5PX');
    expect(violations.join('\n')).toContain('.8em');
  });

  it('allows design radius variables and CSS-wide inheritance keywords', () => {
    expect(
      findDesignTokenViolations(
        'apps/web/src/page.css',
        '.page { border-radius: var(--radius-sm); } .child { border-radius: inherit; }',
      ),
    ).toEqual([]);
    const violations = findDesignTokenViolations(
      'apps/web/src/page.css',
      '.page { border-radius: var(--radius-2xl); } .fallback { border-radius: var(--radius-sm, 3px); }',
    );
    expect(violations).toHaveLength(2);
    expect(violations.join('\n')).toContain('3px');
  });

  it('rejects non-token radius units while allowing square corners and the capsule radius', () => {
    const violations = findDesignTokenViolations(
      'apps/web/src/page.css',
      '.bad { border-radius: 50%; } .fixed { border-radius: 8px; } .zero { border-bottom-left-radius: 0; } .ok { border-radius: var(--radius-pill); }',
    );
    expect(violations).toHaveLength(2);
    expect(violations.join('\n')).toContain('50%');
  });

  it('locks the shared radius and Chinese font minimum in the canonical sheet', () => {
    const violations = findDesignTokenViolations(
      'apps/web/src/styles.css',
      ':root { --radius-lg: 10px; --text-xs: 11px; }',
    );
    expect(violations).toHaveLength(2);
    expect(violations.join('\n')).toContain('--radius-lg must be 16px');
    expect(violations.join('\n')).toContain('--text-xs must be 12px');
  });

  it('applies the same color and shadow boundary to the startup wizard', () => {
    const violations = findDesignTokenViolations(
      'apps/desktop/bootstrap/startup.css',
      ':root { --card: #fff; } .card { background: rgb(0 0 0); box-shadow: 0 1px 2px var(--ink); } .ok { box-shadow: var(--shadow-xs), var(--shadow-focus); }',
    );
    expect(violations).toHaveLength(3);
    expect(violations.join('\n')).toContain('design shadow token');
  });
});

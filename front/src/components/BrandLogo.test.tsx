import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BrandLogo } from './BrandLogo';

afterEach(() => {
  cleanup();
  delete document.documentElement.dataset.theme;
});

describe('ICN AI branding', () => {
  beforeEach(() => {
    document.documentElement.dataset.theme = 'light';
  });

  it('uses the company symbol for compact placements', () => {
    render(<BrandLogo />);
    expect(screen.getByRole('img', { name: /logo/i })).toHaveAttribute('src', '/favicon.svg');
  });

  it('uses the black wordmark in light mode', () => {
    render(<BrandLogo variant="wordmark" />);
    expect(screen.getByRole('img', { name: /logo/i }).getAttribute('src')).toContain('ictas-icn-ai-logo.svg');
  });

  it('uses the white wordmark in dark mode', () => {
    document.documentElement.dataset.theme = 'dark';
    render(<BrandLogo variant="wordmark" />);
    expect(screen.getByRole('img', { name: /logo/i }).getAttribute('src')).toContain(
      'ictas-icn-ai-logo-dark.svg',
    );
  });
});

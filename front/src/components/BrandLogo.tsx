import lightWordmark from '../assets/ictas-icn-ai-logo.svg';
import darkWordmark from '../assets/ictas-icn-ai-logo-dark.svg';
import { appConfig } from '../lib/config/brand';

type BrandLogoProps = {
  className?: string;
  variant?: 'symbol' | 'wordmark';
};

export function BrandLogo({ className, variant = 'symbol' }: BrandLogoProps) {
  const dark = document.documentElement.dataset.theme === 'dark';
  const src = variant === 'symbol' ? '/favicon.svg' : dark ? darkWordmark : lightWordmark;

  return (
    <img
      className={className}
      src={src}
      alt={variant === 'wordmark' ? 'ICTAS AI company logo' : `${appConfig.name} logo`}
    />
  );
}

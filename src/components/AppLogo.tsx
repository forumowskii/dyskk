interface AppLogoProps {
  className?: string;
}

export function AppLogo({ className = 'h-9 w-9' }: AppLogoProps) {
  return (
    <svg className={className} viewBox="0 0 64 64" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="ddLogoBg" x1="8" y1="6" x2="56" y2="58" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#1A73E8" />
          <stop offset="100%" stopColor="#0B57D0" />
        </linearGradient>
      </defs>
      <rect x="4" y="4" width="56" height="56" rx="16" fill="url(#ddLogoBg)" />
      {/* Back drive layer */}
      <path
        d="M17 26.5C17 22.91 19.91 20 23.5 20H30.2C31.58 20 32.9 20.58 33.83 21.6L35.7 23.65H43.5C45.99 23.65 48 25.66 48 28.15V31.5H17V26.5Z"
        fill="#A8C7FA"
      />
      {/* Front drive vault card */}
      <rect x="15" y="27" width="34" height="19" rx="5.5" fill="#FFFFFF" />
      {/* Twin drive bay indicators */}
      <circle cx="22.5" cy="36.5" r="2.5" fill="#0B57D0" />
      <rect x="28" y="34.5" width="14" height="4" rx="2" fill="#C2E7FF" />
    </svg>
  );
}

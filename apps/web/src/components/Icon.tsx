const ICON_PATHS: Record<string, { d: string; strokeWidth?: string }[]> = {
  logo: [{ d: 'M3 12h4l2.5-6 4 12 2.5-6H21' }],
  mail: [
    {
      d: 'M3 6.5A1.5 1.5 0 0 1 4.5 5h15A1.5 1.5 0 0 1 21 6.5v11a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5v-11Z',
    },
    { d: 'm3.5 6.5 8.5 6 8.5-6' },
  ],
  message: [
    { d: 'M21 12a8 8 0 0 1-8 8H4l2.2-3.3A8 8 0 1 1 21 12Z' },
    { d: 'M8.5 11h7M8.5 14.5h4' },
  ],
  bell: [
    { d: 'M18 9a6 6 0 1 0-12 0c0 4-1.5 5.5-1.5 5.5h15S18 13 18 9Z' },
    { d: 'M10 18.5a2 2 0 0 0 4 0' },
  ],
  check: [{ d: 'm5 12.5 4.5 4.5L19 7', strokeWidth: '2' }],
  info: [{ d: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z' }, { d: 'M12 11v6M12 7.75v.5' }],
  alert: [{ d: 'M12 4 2.8 20h18.4L12 4Z' }, { d: 'M12 10v4.5M12 17.5v.5' }],
  refresh: [{ d: 'M20 11a8 8 0 1 0-2.3 5.7' }, { d: 'M20 5v6h-6' }],
  activity: [{ d: 'M3 12h4l2-5 4 10 2-5h6' }],
};

export type IconName = keyof typeof ICON_PATHS;

export function IconSprite() {
  return (
    <svg aria-hidden="true" focusable="false" className="absolute size-0 overflow-hidden">
      {Object.entries(ICON_PATHS).map(([name, paths]) => (
        <symbol key={name} id={`icon-${name}`} viewBox="0 0 24 24">
          {paths.map((path) => (
            <path
              key={path.d}
              d={path.d}
              strokeWidth={path.strokeWidth ?? '1.75'}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ))}
        </symbol>
      ))}
    </svg>
  );
}

export function Icon({ name, size = 'md' }: { name: IconName; size?: 'sm' | 'md' }) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      className={`icon ${size === 'sm' ? 'icon-sm' : ''}`.trim()}
      fill="none"
      stroke="currentColor"
    >
      <use href={`#icon-${name}`} />
    </svg>
  );
}

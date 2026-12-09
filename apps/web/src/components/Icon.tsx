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
  'chevron-down': [{ d: 'm6 9.5 6 6 6-6' }],
  'chevron-up': [{ d: 'm6 14.5 6-6 6 6' }],
  'chevron-left': [{ d: 'm14.5 6-6 6 6 6' }],
  'chevron-right': [{ d: 'm9.5 6 6 6-6 6' }],
  close: [{ d: 'M6 6l12 12M18 6 6 18' }],
  search: [{ d: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14Z' }, { d: 'm16.5 16.5 4 4' }],
  plus: [{ d: 'M12 5v14M5 12h14' }],
  filter: [{ d: 'M4 6h16M7 12h10M10 18h4' }],
  clock: [{ d: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z' }, { d: 'M12 7.5V12l3 2' }],
  upload: [
    { d: 'M12 16V4' },
    { d: 'm7 9 5-5 5 5' },
    { d: 'M4 17v1.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V17' },
  ],
  download: [
    { d: 'M12 4v12' },
    { d: 'm7 11 5 5 5-5' },
    { d: 'M4 17v1.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V17' },
  ],
  'arrow-left': [{ d: 'M19 12H5' }, { d: 'm10 7-5 5 5 5' }],
  'arrow-right': [{ d: 'M5 12h14' }, { d: 'm14 7 5 5-5 5' }],
  more: [{ d: 'M6 12h.5M12 12h.5M18 12h.5' }],
  users: [
    { d: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z' },
    { d: 'M3 20c0-3.3 2.7-5.5 6-5.5s6 2.2 6 5.5' },
    { d: 'M16 5.2a3.5 3.5 0 0 1 0 6.6M17.5 14.8c2.1.6 3.5 2.3 3.5 5.2' },
  ],
  send: [{ d: 'M21 4 3 11l7 2.5L13 21l8-17Z' }, { d: 'm10 13.5 5-5' }],
  'file-text': [
    { d: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z' },
    { d: 'M14 3v5h5' },
    { d: 'M9 13h6M9 17h4' },
  ],
  layers: [{ d: 'm12 3 9 5-9 5-9-5 9-5Z' }, { d: 'm3 13 9 5 9-5' }],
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

export function Icon({
  name,
  size = 'md',
  className,
}: {
  name: IconName;
  size?: 'sm' | 'md';
  className?: string;
}) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      className={`icon ${size === 'sm' ? 'icon-sm' : ''} ${className ?? ''}`.trim()}
      fill="none"
      stroke="currentColor"
    >
      <use href={`#icon-${name}`} />
    </svg>
  );
}

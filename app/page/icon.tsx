// Line icons on a 24px grid, in the colour of the text beside them.
const PATHS = {
  ask: "M12 3a9 9 0 100 18 9 9 0 000-18zM9.6 9.6a2.4 2.4 0 114.2 1.6c-.8.8-1.8 1.1-1.8 2.3M12 16.8v.1",
  work: "M20 12a8 8 0 11-2.4-5.7M20.2 3.2v4.4h-4.4",
  folder: "M3.5 7A2.5 2.5 0 016 4.5h3.5L12 7h6a2.5 2.5 0 012.5 2.5V17a2.5 2.5 0 01-2.5 2.5H6A2.5 2.5 0 013.5 17z",
  copy: "M9 9h10v11H9zM5 15V4h10",
  back: "M15 5l-7 7 7 7",
  next: "M9 5l7 7-7 7",
  down: "M6 9l6 6 6-6",
  check: "M5 12.5l4.5 4.5L19 7.5",
  pause: "M9 6v12M15 6v12",
  out: "M8 16L17 7M9 7h8v8",
  warn: "M12 4L2.8 20h18.4zM12 10v4.5M12 17.4v.1",
  clock: "M12 7v5l3.2 2M12 3.5a8.5 8.5 0 100 17 8.5 8.5 0 000-17z",
  cancel: "M12 3a9 9 0 100 18 9 9 0 000-18zM9 9l6 6M15 9l-6 6",
  send: "M12 19V5M6 11l6-6 6 6",
  plus: "M12 5v14M5 12h14",
  play: "M8 5.5v13l10.5-6.5z",
  list: "M4 6h16M4 12h16M4 18h16",
  doc: "M7 3.5h7l4 4v11.5a1.5 1.5 0 01-1.5 1.5H7A1.5 1.5 0 015.5 19V5A1.5 1.5 0 017 3.5zM9 12h6M9 16h4",
  gear: "M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4",
  close: "M6 6l12 12M18 6L6 18",
};
export type IconName = keyof typeof PATHS;

export const More = () => (
  <svg width={24} height={24} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <circle cx="5" cy="12" r="2" />
    <circle cx="12" cy="12" r="2" />
    <circle cx="19" cy="12" r="2" />
  </svg>
);

export const Icon = ({ name, size = 20 }: { name: IconName; size?: number }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d={PATHS[name]} />
  </svg>
);

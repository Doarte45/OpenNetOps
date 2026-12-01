// One stroke-icon set for every chrome control, so the title bar, canvas
// tools and panels share a single visual language (16px grid, 1.5 stroke).
import type { ReactNode, SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement> & { size?: number };

function Icon({ size = 16, children, ...rest }: IconProps & { children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...rest}
    >
      {children}
    </svg>
  );
}

export const IconSelect = (p: IconProps) => (
  <Icon {...p}><path d="M3.5 2.5 12 7.2l-3.6 1.1-1.6 3.6z" /></Icon>
);
export const IconHand = (p: IconProps) => (
  <Icon {...p}>
    <path d="M5.5 8V3.8a1 1 0 0 1 2 0V7.5M7.5 7V2.8a1 1 0 0 1 2 0V7M9.5 7V3.8a1 1 0 0 1 2 0V9.5c0 2.5-1.7 4-4 4-1.7 0-2.7-.8-3.6-2.1L2.4 8.8a1 1 0 0 1 1.6-1.2l1.5 1.6" />
  </Icon>
);
export const IconRect = (p: IconProps) => (
  <Icon {...p}><rect x="2.5" y="3.5" width="11" height="9" rx="1.5" /></Icon>
);
export const IconEllipse = (p: IconProps) => (
  <Icon {...p}><ellipse cx="8" cy="8" rx="5.5" ry="4.5" /></Icon>
);
export const IconText = (p: IconProps) => (
  <Icon {...p}><path d="M3.5 4V3h9v1M8 3v10M6 13h4" /></Icon>
);
export const IconLink = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="3.8" cy="12.2" r="1.8" />
    <circle cx="12.2" cy="3.8" r="1.8" />
    <path d="m5.1 10.9 5.8-5.8" />
  </Icon>
);
export const IconTrash = (p: IconProps) => (
  <Icon {...p}><path d="M2.5 4.5h11M6.5 4.5V3h3v1.5M4 4.5l.7 8.2a1 1 0 0 0 1 .8h4.6a1 1 0 0 0 1-.8l.7-8.2" /></Icon>
);
export const IconTag = (p: IconProps) => (
  <Icon {...p}>
    <path d="M2.5 8.2V3.5a1 1 0 0 1 1-1h4.7l5.3 5.3a1 1 0 0 1 0 1.4l-4.3 4.3a1 1 0 0 1-1.4 0z" />
    <circle cx="5.5" cy="5.5" r=".8" fill="currentColor" stroke="none" />
  </Icon>
);
export const IconLock = (p: IconProps) => (
  <Icon {...p}><rect x="3" y="7" width="10" height="6.5" rx="1.5" /><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" /></Icon>
);
export const IconUnlock = (p: IconProps) => (
  <Icon {...p}><rect x="3" y="7" width="10" height="6.5" rx="1.5" /><path d="M5.5 7V5a2.5 2.5 0 0 1 4.9-.7" /></Icon>
);
export const IconHelp = (p: IconProps) => (
  <Icon {...p}><circle cx="8" cy="8" r="6" /><path d="M6.3 6.2a1.8 1.8 0 0 1 3.5.5c0 1.2-1.8 1.5-1.8 2.6M8 11.3v.1" /></Icon>
);
export const IconSearch = (p: IconProps) => (
  <Icon {...p}><circle cx="7" cy="7" r="4.5" /><path d="m10.5 10.5 3 3" /></Icon>
);
export const IconChevronDown = (p: IconProps) => (
  <Icon {...p}><path d="m4.5 6.5 3.5 3.5 3.5-3.5" /></Icon>
);
export const IconChevronRight = (p: IconProps) => (
  <Icon {...p}><path d="m6.5 4.5 3.5 3.5-3.5 3.5" /></Icon>
);
export const IconPanelLeft = ({ filled, ...p }: IconProps & { filled?: boolean }) => (
  <Icon {...p}>
    {filled && <path d="M4 2.5h2v11H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2z" fill="currentColor" stroke="none" opacity=".55" />}
    <rect x="2" y="2.5" width="12" height="11" rx="2" />
    <path d="M6 2.5v11" />
  </Icon>
);
export const IconPanelRight = ({ filled, ...p }: IconProps & { filled?: boolean }) => (
  <Icon {...p}>
    {filled && <path d="M10 2.5h2a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-2z" fill="currentColor" stroke="none" opacity=".55" />}
    <rect x="2" y="2.5" width="12" height="11" rx="2" />
    <path d="M10 2.5v11" />
  </Icon>
);
export const IconPlus = (p: IconProps) => (
  <Icon {...p}><path d="M8 3.5v9M3.5 8h9" /></Icon>
);
export const IconClose = (p: IconProps) => (
  <Icon {...p}><path d="m4 4 8 8M12 4l-8 8" /></Icon>
);
export const IconArrowUp = (p: IconProps) => (
  <Icon {...p}><path d="M8 13V3.5M4 7.5l4-4 4 4" /></Icon>
);
export const IconStop = (p: IconProps) => (
  <Icon {...p}><rect x="4" y="4" width="8" height="8" rx="1.5" fill="currentColor" /></Icon>
);
export const IconPaperclip = (p: IconProps) => (
  <Icon {...p}><path d="M13.5 7.5l-5.6 5.6a3.5 3.5 0 01-5-5l6-6a2.3 2.3 0 013.3 3.3l-6 6a1.2 1.2 0 01-1.7-1.7l5.3-5.3" /></Icon>
);
export const IconTerminal = (p: IconProps) => (
  <Icon {...p}><rect x="1.5" y="2.5" width="13" height="11" rx="2" /><path d="m4.5 6.5 2 1.5-2 1.5M8 10h3.5" /></Icon>
);
export const IconCheck = (p: IconProps) => (
  <Icon {...p}><path d="m3.5 8.5 3 3 6-7" /></Icon>
);
export const IconFolder = (p: IconProps) => (
  <Icon {...p}><path d="M2 4.5a1 1 0 0 1 1-1h3.2l1.5 1.5H13a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z" /></Icon>
);
export const IconSparkle = (p: IconProps) => (
  <Icon {...p}><path d="M8 2.5 9.2 6.8 13.5 8l-4.3 1.2L8 13.5 6.8 9.2 2.5 8l4.3-1.2z" /></Icon>
);
export const IconBrain = (p: IconProps) => (
  <Icon {...p}><path d="M6 13.5V3a2 2 0 0 0-3.4 1.4A2 2 0 0 0 2 8a2.2 2.2 0 0 0 1.5 3.6A2 2 0 0 0 6 13.5zM10 13.5V3a2 2 0 0 1 3.4 1.4A2 2 0 0 1 14 8a2.2 2.2 0 0 1-1.5 3.6A2 2 0 0 1 10 13.5z" /></Icon>
);
export const IconFile = (p: IconProps) => (
  <Icon {...p}><path d="M4 1.5h5l3.5 3.5v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-11.5a1 1 0 0 1 1-1z" /><path d="M9 1.5V5h3.5" /></Icon>
);
export const IconMore = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="3.5" cy="8" r="1.1" fill="currentColor" stroke="none" />
    <circle cx="8" cy="8" r="1.1" fill="currentColor" stroke="none" />
    <circle cx="12.5" cy="8" r="1.1" fill="currentColor" stroke="none" />
  </Icon>
);
export const IconChat = (p: IconProps) => (
  <Icon {...p}><path d="M3 3.5h10a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H7l-3 2.5v-2.5H3a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1z" /></Icon>
);
export const IconCopy = (p: IconProps) => (
  <Icon {...p}><rect x="5.5" y="5.5" width="8" height="8" rx="1.5" /><path d="M10.5 5.5V4a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5" /></Icon>
);
export const IconDocument = (p: IconProps) => (
  <Icon {...p}><path d="M4.5 1.5h4.5l3.5 3.5v8.5a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1z" /><path d="M9 1.5V5h3.5" /></Icon>
);
export const IconPencil = (p: IconProps) => (
  <Icon {...p}><path d="M3 13l.8-3.2L10.6 3l2.4 2.4-6.8 6.8z" /><path d="M9.2 4.4l2.4 2.4" /></Icon>
);
/** A link with a port tag on it: toggles interface names on the canvas. */
export const IconPortLabels = (p: IconProps) => (
  <Icon {...p}>
    <path d="M1.5 8h3M11.5 8h3" />
    <rect x="4.5" y="5.5" width="7" height="5" rx="1.5" />
  </Icon>
);
export const IconSun = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="8" cy="8" r="2.75" />
    <path d="M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1.06 1.06M11.54 11.54l1.06 1.06M3.4 12.6l1.06-1.06M11.54 4.46l1.06-1.06" />
  </Icon>
);
export const IconMoon = (p: IconProps) => (
  <Icon {...p}><path d="M13.2 9.6A5.5 5.5 0 0 1 6.4 2.8a5.5 5.5 0 1 0 6.8 6.8z" /></Icon>
);
export const IconMonitor = (p: IconProps) => (
  <Icon {...p}>
    <rect x="1.75" y="2.5" width="12.5" height="8.5" rx="1.5" />
    <path d="M5.5 13.75h5M8 11v2.75" />
  </Icon>
);

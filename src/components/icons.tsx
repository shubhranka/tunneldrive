// Stroke icons from the design mockup.
type IconProps = { size?: number };

const base = {
  "aria-hidden": true,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeLinecap: "round",
} as const;

export function PlusIcon({ size = 16 }: IconProps) {
  return (
    <svg {...base} width={size} height={size} strokeWidth={2}>
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

export function SparkIcon({ size = 16 }: IconProps) {
  return (
    <svg {...base} width={size} height={size} strokeWidth={2}>
      <path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5L18 18M6 18l2.5-2.5M15.5 8.5L18 6" />
    </svg>
  );
}

export function ArrowIcon({ size = 16 }: IconProps) {
  return (
    <svg {...base} width={size} height={size} strokeWidth={2.2} strokeLinejoin="round">
      <path d="M5 12h14M13 6l6 6-6 6" />
    </svg>
  );
}

export function CloseIcon({ size = 12 }: IconProps) {
  return (
    <svg {...base} width={size} height={size} strokeWidth={2.2}>
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  );
}

export function EditIcon({ size = 13 }: IconProps) {
  return (
    <svg {...base} width={size} height={size} strokeWidth={2} strokeLinejoin="round">
      <path d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4" />
    </svg>
  );
}

export function StopIcon({ size = 9 }: IconProps) {
  return (
    <svg aria-hidden width={size} height={size} viewBox="0 0 10 10">
      <rect width="10" height="10" rx="2" fill="currentColor" />
    </svg>
  );
}

/** The TunnelDrive mark, from design/Logo 2 · Speed chevrons. */
export function LogoMark({ size = 18 }: IconProps) {
  return (
    <svg
      aria-hidden
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      stroke="var(--accent)"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M8 12l20 20-20 20" strokeWidth={7} />
      <path d="M30 19l13 13-13 13" strokeOpacity={0.6} strokeWidth={5.5} />
      <path d="M46 25l7 7-7 7" strokeOpacity={0.3} strokeWidth={4} />
    </svg>
  );
}

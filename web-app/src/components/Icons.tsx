import type { SVGProps } from "react";

type P = SVGProps<SVGSVGElement> & { size?: number };

const base = (size: number | undefined, props: SVGProps<SVGSVGElement>) => ({
  width: size ?? 20,
  height: size ?? 20,
  viewBox: "0 0 24 24",
  fill: "currentColor",
  "aria-hidden": true,
  ...props,
});

export const IconFirst = ({ size, ...p }: P) => (
  <svg {...base(size, p)}><path d="M6 5h2.4v14H6zM19 5.6v12.8L9.6 12z" /></svg>
);
export const IconPrev = ({ size, ...p }: P) => (
  <svg {...base(size, p)}><path d="M16.6 4.4 18.4 6.2 12.6 12l5.8 5.8-1.8 1.8L9 12z" /></svg>
);
export const IconNext = ({ size, ...p }: P) => (
  <svg {...base(size, p)}><path d="M7.4 4.4 5.6 6.2 11.4 12l-5.8 5.8 1.8 1.8L15 12z" /></svg>
);
export const IconLast = ({ size, ...p }: P) => (
  <svg {...base(size, p)}><path d="M15.6 5H18v14h-2.4zM5 5.6v12.8L14.4 12z" /></svg>
);
export const IconPlay = ({ size, ...p }: P) => (
  <svg {...base(size, p)}><path d="M7 4.5v15l12.5-7.5z" /></svg>
);
export const IconPause = ({ size, ...p }: P) => (
  <svg {...base(size, p)}><path d="M6.5 4.5h4v15h-4zM13.5 4.5h4v15h-4z" /></svg>
);
export const IconFlip = ({ size, ...p }: P) => (
  <svg {...base(size, p)}>
    <path d="M7 3 3 7.2h3V17h2V7.2h3zM17 21l4-4.2h-3V7h-2v9.8h-3z" />
  </svg>
);
export const IconSettings = ({ size, ...p }: P) => (
  <svg {...base(size, p)}>
    <path d="M19.4 13c.04-.33.06-.66.06-1s-.02-.67-.06-1l2.1-1.65a.5.5 0 0 0 .12-.64l-2-3.46a.5.5 0 0 0-.6-.22l-2.5 1a7.3 7.3 0 0 0-1.7-1l-.38-2.65A.5.5 0 0 0 14 2h-4a.5.5 0 0 0-.5.42l-.37 2.65c-.62.25-1.19.6-1.72 1l-2.49-1a.5.5 0 0 0-.6.22l-2 3.46a.5.5 0 0 0 .12.64L4.56 11a7.9 7.9 0 0 0 0 2l-2.1 1.65a.5.5 0 0 0-.12.64l2 3.46c.13.22.39.3.6.22l2.5-1c.52.4 1.1.74 1.71 1l.38 2.65c.04.24.25.42.49.42h4c.25 0 .45-.18.5-.42l.37-2.65c.62-.26 1.19-.6 1.72-1l2.49 1c.23.08.48 0 .6-.22l2-3.46a.5.5 0 0 0-.12-.64zM12 15.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7z" />
  </svg>
);
export const IconVolume = ({ size, muted, ...p }: P & { muted?: boolean }) => (
  <svg {...base(size, p)}>
    <path d="M3 9v6h4l5 5V4L7 9z" />
    {muted ? (
      <path d="M16 9l5 6M21 9l-5 6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    ) : (
      <path d="M16.5 12A4.5 4.5 0 0 0 14 8v8a4.5 4.5 0 0 0 2.5-4zM14 3.2v2.1a7 7 0 0 1 0 13.4v2.1a9 9 0 0 0 0-17.6z" />
    )}
  </svg>
);
export const IconUpload = ({ size, ...p }: P) => (
  <svg {...base(size, p)}><path d="M5 20h14v-2H5zm7-16-6 6h4v6h4v-6h4z" /></svg>
);
export const IconClose = ({ size, ...p }: P) => (
  <svg {...base(size, p)}><path d="M18.3 5.7 16.9 4.3 12 9.2 7.1 4.3 5.7 5.7 10.6 12l-4.9 4.9 1.4 1.4 4.9-4.9 4.9 4.9 1.4-1.4-4.9-4.9z" /></svg>
);
export const IconBoardPlus = ({ size, ...p }: P) => (
  <svg {...base(size, p)}><path d="M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6z" /></svg>
);

export const IconDownload = ({ size, ...p }: P) => (
  <svg {...base(size, p)}><path d="M5 20h14v-2H5zm7-2 6-6h-4V6h-4v6H6z" /></svg>
);

export const IconBoardMinus = ({ size, ...p }: P) => (
  <svg {...base(size, p)}><path d="M5 11h14v2H5z" /></svg>
);
export const IconChip = ({ size, ...p }: P) => (
  <svg {...base(size, p)}>
    <path d="M9 9h6v6H9zm12 2V9h-2V7a2 2 0 0 0-2-2h-2V3h-2v2h-2V3H9v2H7a2 2 0 0 0-2 2v2H3v2h2v2H3v2h2v2a2 2 0 0 0 2 2h2v2h2v-2h2v2h2v-2h2a2 2 0 0 0 2-2v-2h2v-2h-2v-2zm-4 6H7V7h10z" />
  </svg>
);
export const IconStop = ({ size, ...p }: P) => (
  <svg {...base(size, p)}><path d="M6 6h12v12H6z" /></svg>
);

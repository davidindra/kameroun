/** Simple line icons (24 x 24, stroke = currentColor). */
const icon = (body: string) =>
  `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

export const icons = {
  camera: icon('<path d="M3 8a2 2 0 0 1 2-2h2l2-2h6l2 2h2a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><circle cx="12" cy="13" r="4"/>'),
  monitor: icon('<rect x="5" y="2" width="14" height="20" rx="2"/><path d="M11 18h2"/>'),
  speaker: icon('<path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M16 9a4 4 0 0 1 0 6"/><path d="M19 6a8 8 0 0 1 0 12"/>'),
  muted: icon('<path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M17 9l5 6"/><path d="M22 9l-5 6"/>'),
  mic: icon('<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0"/><path d="M12 18v4"/>'),
  torch: icon('<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>'),
  switch: icon('<path d="M4 12a8 8 0 0 1 14-5.3L20 9"/><path d="M20 4v5h-5"/><path d="M20 12a8 8 0 0 1-14 5.3L4 15"/><path d="M4 20v-5h5"/>'),
  fullscreen: icon('<path d="M4 9V4h5"/><path d="M15 4h5v5"/><path d="M20 15v5h-5"/><path d="M9 20H4v-5"/>'),
  plus: icon('<path d="M12 5v14"/><path d="M5 12h14"/>'),
  trash: icon('<path d="M4 7h16"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M6 7l1 13h10l1-13"/><path d="M9 7V4h6v3"/>'),
  qr: icon('<rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><path d="M14 14h3v3h-3z"/><path d="M20 14v7h-3"/>'),
  scan: icon('<path d="M3 8V5a2 2 0 0 1 2-2h3"/><path d="M16 3h3a2 2 0 0 1 2 2v3"/><path d="M21 16v3a2 2 0 0 1-2 2h-3"/><path d="M8 21H5a2 2 0 0 1-2-2v-3"/><path d="M7 12h10"/>'),
  moon: icon('<path d="M20 14.5A8 8 0 1 1 9.5 4 6.5 6.5 0 0 0 20 14.5z"/>'),
  lock: icon('<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>'),
  back: icon('<path d="M15 18l-6-6 6-6"/>'),
  more: icon('<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>'),
  copy: icon('<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/>'),
  info: icon('<circle cx="12" cy="12" r="9"/><path d="M12 11v6"/><path d="M12 7.5v.5"/>'),
  rotate: icon('<rect x="8.5" y="4.5" width="7" height="15" rx="1.5" transform="rotate(45 12 12)"/><path d="M2.6 10.6A9.5 9.5 0 0 1 10.6 2.6"/><path d="M8.3 1.1 10.6 2.6 9 4.9"/><path d="M21.4 13.4a9.5 9.5 0 0 1-8 8"/><path d="M15.7 22.9 13.4 21.4 15 19.1"/>'),
  screenOn: icon('<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="M4.9 4.9l1.4 1.4"/><path d="M17.7 17.7l1.4 1.4"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="M4.9 19.1l1.4-1.4"/><path d="M17.7 6.3l1.4-1.4"/>'),
  exitFullscreen: icon('<path d="M9 4v5H4"/><path d="M20 9h-5V4"/><path d="M15 20v-5h5"/><path d="M4 15h5v5"/>'),
  check: icon('<path d="M5 12l5 5 9-10"/>'),
  home: icon('<path d="M3 11l9-8 9 8"/><path d="M5 10v10h14V10"/>'),
  pencil: icon('<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>'),
  chevron: icon('<path d="M6 9l6 6 6-6"/>'),
  bell: icon('<path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4z"/><path d="M10 21a2 2 0 0 0 4 0"/>'),
  plug: icon('<path d="M9 2v5"/><path d="M15 2v5"/><path d="M6 7h12v4a6 6 0 0 1-12 0z"/><path d="M12 17v5"/>'),
  arrow: icon('<path d="M5 12h14"/><path d="M13 6l6 6-6 6"/>'),
  headphones: icon('<path d="M4 15v-3a8 8 0 0 1 16 0v3"/><rect x="3" y="14" width="4" height="7" rx="1.5"/><rect x="17" y="14" width="4" height="7" rx="1.5"/>'),
};

/** Signal bars: 1 to 3 bars are bright, the others are dim. */
export function barsIcon(level: number): string {
  const bar = (i: number, x: number, y: number) =>
    `<rect x="${x}" y="${y}" width="4" height="${20 - y}" rx="1" fill="currentColor" stroke="none" opacity="${i <= level ? 1 : 0.3}"/>`;
  return icon(bar(1, 3, 14) + bar(2, 10, 9) + bar(3, 17, 4));
}

/** A battery with a fill for the level (0 to 1), and a flash when it charges. */
export function batteryIcon(level: number, charging: boolean): string {
  const w = Math.max(1.5, Math.round(14 * Math.min(1, Math.max(0, level)) * 10) / 10);
  const flash = charging ? '<path d="M11.5 8.5 9 12.5h3l-1.5 3" stroke="#10141f" stroke-width="1.6" fill="none"/>' : "";
  return icon(`<rect x="2" y="7" width="18" height="10" rx="2"/><path d="M22 10.5v3"/><rect x="4" y="9" width="${w}" height="6" rx="0.8" fill="currentColor" stroke="none"/>${flash}`);
}

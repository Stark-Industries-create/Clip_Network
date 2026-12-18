/** "2 h 5 min", "45 min", or "19 s" for a video under a minute (which would otherwise read "0 min"). */
export function length(sec: number) {
  if (sec < 60) return `${Math.max(1, Math.round(sec))} s`;
  const h = Math.floor(sec / 3600);
  const m = Math.round((sec % 3600) / 60);
  return h ? (m ? `${h} h ${m} min` : `${h} h`) : `${m} min`;
}

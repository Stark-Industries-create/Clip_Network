/**
 * The home page's style pills and the clip style they pick for one run (sent as `style` with a pasted
 * replay, or as the defaults of a newly added channel).
 */

export type StylePills = { wordPop: boolean; facecamSplit: boolean; autoSfx: boolean };

export const DEFAULT_PILLS: StylePills = { wordPop: true, facecamSplit: true, autoSfx: true };

export type RunStyle = {
  captionStyle: 'HIGH_ENERGY' | 'CLEAN_MINIMAL';
  layout: 'SPLIT_FACECAM_BOTTOM' | 'CENTER_CROP_9_16';
  enableSfx: boolean;
};

/** Word-pop captions are the high-energy style; off, captions stay clean and minimal. */
export function runStyleFromPills(pills: StylePills): RunStyle {
  return {
    captionStyle: pills.wordPop ? 'HIGH_ENERGY' : 'CLEAN_MINIMAL',
    layout: pills.facecamSplit ? 'SPLIT_FACECAM_BOTTOM' : 'CENTER_CROP_9_16',
    enableSfx: pills.autoSfx,
  };
}

/** The same style as a new channel's defaults (`POST /api/v1/creators`). */
export function creatorDefaultsFromPills(pills: StylePills) {
  const style = runStyleFromPills(pills);
  return { defaultCaptionStyle: style.captionStyle, defaultLayout: style.layout, enableSfx: style.enableSfx };
}

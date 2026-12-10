// State of the first-song guide (drawn by guide.ts).

export interface GuideUi {
  /** Shown beside the pads (chassis) or above the screen (compact). */
  open: boolean;
  /** The user closed it: an empty project mentions it instead of opening it. */
  off: boolean;
  /** Where this session last exported the song as audio. */
  exported: string | null;
}

export function newGuideUi(): GuideUi {
  return { open: false, off: false, exported: null };
}

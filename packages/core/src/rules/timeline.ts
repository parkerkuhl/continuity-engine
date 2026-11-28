/** Timelines (SPEC "Timelines"): reading an older prose Timeline page into dated lines. */

/** The world's Timeline page: the concept with slug `timeline` (as the worldbuilding module names it). */
export const TIMELINE_SLUG = "timeline";

/** One dated line of a Timeline page: "- **Year 201**: the Night of No Lights." */
export interface TimelineLine {
  when: string;
  text: string;
}

/**
 * Reads a Timeline page section into dated lines (for turning an older prose Timeline page into entries). A dated line is a list item that starts with bold text, such as
 * `- **Year 201**: the Night of No Lights.` or `* **Before the Compact** - ...`; any other text is intro.
 * A bold-only list item with indented lines under it takes those lines as its text.
 */
export function timelineLines(body: string): { intro: string; entries: TimelineLine[] } {
  const entries: TimelineLine[] = [];
  const intro: string[] = [];
  let fence = false;
  let last: TimelineLine | null = null;
  for (const line of body.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    const m = !fence && line.match(/^\s{0,3}(?:[-*+]|\d+[.)])\s+\*\*(.+?)\*\*\s*(?:[:.\-\u2013\u2014]\s*)?(.*)$/u);
    if (m) {
      last = { when: m[1]!.replace(/[:.]$/, "").trim(), text: m[2]!.trim() };
      entries.push(last);
    } else if (last && /^\s{2,}\S/.test(line) && !fence) {
      last.text = [last.text, line.trim().replace(/^[-*+]\s+/, "")].filter(Boolean).join(" ");
    } else {
      last = null;
      intro.push(line);
    }
  }
  return { intro: intro.join("\n").trim(), entries };
}

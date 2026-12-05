/** The PC sheet: name, health and stress, bonds, stats, what they carry, trackers and notes. */
export function text(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return v.map(text).filter(Boolean).join(", ");
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    if ("current" in o && "max" in o) return `${text(o.current)}/${text(o.max)}`;
    if ("name" in o)
      return [
        text(o.name),
        ...Object.entries(o)
          .filter(([k]) => k !== "name")
          .map(([, x]) => text(x)),
      ]
        .filter(Boolean)
        .join(": ");
    return Object.entries(o)
      .map(([k, x]) => `${k} ${text(x)}`)
      .join(", ");
  }
  return "";
}
const signed = (v: unknown) => (typeof v === "number" && v > 0 ? `+${v}` : text(v));
/** A bond as [who, what]: an object's name and the rest, or a "Name: relation" string split at the first colon. */
function bond(b: unknown): [string, string] {
  if (b && typeof b === "object" && !Array.isArray(b) && "name" in b) {
    const o = b as Record<string, unknown>;
    return [
      text(o.name),
      Object.entries(o)
        .filter(([k]) => k !== "name")
        .map(([, x]) => text(x))
        .filter(Boolean)
        .join(", "),
    ];
  }
  const t = text(b);
  const i = t.indexOf(":");
  return i > 0 ? [t.slice(0, i).trim(), t.slice(i + 1).trim()] : [t, ""];
}
export const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, " ");
/** "3/6 (shaken)" as current, max and the note; null when the value isn't a count out of a max. */
export function meterParts(v: unknown): { now: number; max: number; note: string } | null {
  const m = /^\s*(\d+)\s*\/\s*(\d+)\s*(.*)$/s.exec(text(v));
  if (!m) return null;
  const max = Number(m[2]);
  if (!max) return null;
  return { now: Number(m[1]), max, note: (m[3] ?? "").trim().replace(/^[(\-–—:,;\s]+|[)\s]+$/g, "") };
}

function Meter({ label, value, tone }: { label: string; value: unknown; tone: "danger" | "warn" }) {
  const p = meterParts(value);
  const bar = tone === "danger" ? "bg-danger" : "bg-warn";
  if (!p)
    return (
      <div className="flex flex-col gap-0.5">
        <span className="caps">{label}</span>
        <span className="text-body">{text(value)}</span>
      </div>
    );
  const pct = Math.max(0, Math.min(100, (p.now / p.max) * 100));
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-baseline justify-between gap-2">
        <span className="caps">{label}</span>
        <span className="font-semibold tabular-nums">
          {p.now} <span className="font-normal text-muted">/ {p.max}</span>
        </span>
      </div>
      <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={p.max} aria-valuenow={p.now} className="h-2 overflow-hidden rounded-full bg-sunken">
        <div className={`h-full rounded-full ${bar}`} style={{ width: `${pct}%` }} />
      </div>
      {p.note && <span className="text-[13px] text-muted">{p.note}</span>}
    </div>
  );
}

/** A stat short enough for a tile (a number, or a few characters), split from a leading number's note. */
function statTile(v: unknown): { value: string; note: string } | null {
  const t = signed(v);
  if (typeof v === "number" || t.length <= 8) return { value: t, note: "" };
  const m = /^([+-]?\d+)\s*(?:[(\-–—:,;]\s*)?(.+?)\)?$/s.exec(t);
  return m?.[1] && m[2] && m[2].length <= 40 ? { value: m[1], note: m[2] } : null;
}

const KNOWN = new Set(["name", "stats", "health", "stress", "inventory", "bonds", "trackers", "flaw_notes"]);

export function PcSheetBody({ data, showName = true, showInventory = true }: { data: Record<string, unknown>; showName?: boolean; showInventory?: boolean }) {
  const stats = data.stats && typeof data.stats === "object" ? Object.entries(data.stats as Record<string, unknown>) : [];
  const bonds = Array.isArray(data.bonds) ? data.bonds : [];
  const trackers = data.trackers && typeof data.trackers === "object" ? Object.entries(data.trackers as Record<string, unknown>) : [];
  const extra = Object.entries(data).filter(([k]) => !KNOWN.has(k));
  const tiles: { k: string; value: string; note: string }[] = [];
  const longStats: [string, unknown][] = [];
  for (const [k, v] of stats) {
    const t = statTile(v);
    if (t) tiles.push({ k, ...t });
    else longStats.push([k, v]);
  }
  return (
    <>
      {showName && typeof data.name === "string" && <PcName name={data.name} />}
      {(data.health !== undefined || data.stress !== undefined) && (
        <div className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
          {data.health !== undefined && <Meter label="Health" value={data.health} tone="danger" />}
          {data.stress !== undefined && <Meter label="Stress" value={data.stress} tone="warn" />}
        </div>
      )}
      {tiles.length > 0 && (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(104px,1fr))] gap-2">
          {tiles.map(({ k, value, note }) => (
            <div key={k} className="flex flex-col rounded-md border border-line-soft bg-canvas px-3 py-2">
              <span className="text-xs leading-tight text-muted">{cap(k)}</span>
              <b className="mt-0.5 font-serif text-[20px] leading-tight font-semibold tabular-nums">{value}</b>
              {note && <span className="text-xs leading-snug text-muted">{note}</span>}
            </div>
          ))}
        </div>
      )}
      {longStats.length > 0 && (
        <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1.5 border-t border-line-soft pt-3">
          {longStats.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-muted">{cap(k)}</dt>
              <dd>{text(v)}</dd>
            </div>
          ))}
        </dl>
      )}
      {bonds.length > 0 && (
        <div>
          <h3 className="caps mb-1.5">Bonds</h3>
          <ul className="grid gap-x-6 gap-y-1.5 sm:grid-cols-[repeat(auto-fill,minmax(240px,1fr))]">
            {bonds.map((b, i) => {
              const [who, what] = bond(b);
              return (
                <li key={i} className="border-l-2 border-accent pl-2.5 leading-snug">
                  <b className="font-semibold">{who}</b>
                  {what && <span className="block text-[13px] text-muted">{what}</span>}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {showInventory && Array.isArray(data.inventory) && data.inventory.length > 0 && (
        <div>
          <h3 className="caps mb-1.5">Carrying</h3>
          <ul className="list-disc space-y-0.5 pl-5 marker:text-faint">
            {data.inventory.map((x, i) => (
              <li key={i}>{text(x)}</li>
            ))}
          </ul>
        </div>
      )}
      {(trackers.length > 0 || extra.length > 0) && (
        <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1.5">
          {[...trackers, ...extra].map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-muted">{cap(k)}</dt>
              <dd>{text(v)}</dd>
            </div>
          ))}
        </dl>
      )}
      {typeof data.flaw_notes === "string" && data.flaw_notes && <p className="text-[13px] text-muted">{data.flaw_notes}</p>}
    </>
  );
}

/** The PC's name, with a long parenthetical ("Finley (Red, Lambda clan)") moved to a muted second line. */
function PcName({ name }: { name: string }) {
  const i = name.indexOf(" (");
  const main = i > 0 ? name.slice(0, i) : name;
  const sub = i > 0 ? name.slice(i + 2).replace(/\)\s*$/, "") : "";
  return (
    <div>
      <p className="font-serif text-[22px] leading-tight font-bold">{main}</p>
      {sub && <p className="text-[13px] text-muted italic">{sub}</p>}
    </div>
  );
}

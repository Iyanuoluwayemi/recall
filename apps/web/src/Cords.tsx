import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

export type CordState = "live" | "picked" | "cut" | "own";
export interface Cord { id: string; weight: "high" | "medium" | "low" | "own"; state: CordState }

const GAP = { high: 13, medium: 10, low: 8, own: 8 };

/**
 * Draws a cord from the account (`data-hub`) to every row (`data-cord={id}`)
 * inside it. Purely decorative: the rows carry the same facts as text.
 */
export function Cords({ cords, className = "", children }: { cords: Cord[]; className?: string; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [paths, setPaths] = useState<Record<string, string>>({});
  const latest = useRef(() => {});

  latest.current = () => {
    const root = box.current;
    const hub = root?.querySelector("[data-hub]");
    if (!root || !hub) return;
    const o = root.getBoundingClientRect();
    const h = hub.getBoundingClientRect();
    const rows = new Map([...root.querySelectorAll<HTMLElement>("[data-cord]")].map((el) => [el.dataset["cord"], el]));
    const ends = cords.flatMap((c) => {
      const el = rows.get(c.id);
      if (!el) return [];
      const r = el.getBoundingClientRect();
      return [{ ...c, x: r.left - o.left, y: r.top - o.top + 34 }];
    });
    // Beside the rows, cords fan out. Above them, they drop down as a bundle.
    const stacked = ends[0] ? h.bottom - o.top <= ends[0].y && h.right - o.left > ends[0].x : false;
    const span = ends.reduce((n, e) => n + GAP[e.weight], 0);
    let at = 0;
    const next: Record<string, string> = {};
    for (const e of ends) {
      const lane = at + GAP[e.weight] / 2;
      at += GAP[e.weight];
      if (stacked) {
        const x = h.left - o.left + 6 + (span - lane) * 0.62;
        const r = Math.max(4, Math.min(14, e.x - x));
        next[e.id] = `M${x} ${h.bottom - o.top - 2}V${e.y - r}Q${x} ${e.y} ${x + r} ${e.y}H${e.x + 2}`;
      } else {
        const x = h.right - o.left - 2;
        const y = (h.top + h.bottom) / 2 - o.top + lane - span / 2;
        const bend = (e.x - x) * 0.55;
        next[e.id] = `M${x} ${y}C${x + bend} ${y} ${e.x - bend} ${e.y} ${e.x + 2} ${e.y}`;
      }
    }
    setPaths((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next));
  };

  useLayoutEffect(() => latest.current());
  useEffect(() => {
    const watch = new ResizeObserver(() => latest.current());
    watch.observe(box.current!);
    for (const el of box.current!.querySelectorAll("[data-hub], [data-panel]")) watch.observe(el);
    void document.fonts.ready.then(() => latest.current());
    return () => watch.disconnect();
  }, []);

  return (
    <div ref={box} className={`cords ${className}`}>
      <svg className="wires" aria-hidden="true">
        {cords.map((c) => paths[c.id] && (
          <g key={c.id} className={`cord ${c.weight} ${c.state}`}>
            <path className="wire" d={paths[c.id]} pathLength={1} />
            <path className="flow" d={paths[c.id]} pathLength={1} />
          </g>
        ))}
      </svg>
      {children}
    </div>
  );
}

import { createLibrary, defineComponent, defineFunction, reactive, useStateField } from "@openuidev/react-lang";
import { useId, type PointerEvent } from "react";
import { z } from "zod/v4";
import { baseComponents } from "../../vendor/openui/lib/library";
import { functions } from "../../vendor/openui/lib/functions";
import { fg } from "../../vendor/openui/lib/components/style";
import { availableRange, endpoint, snap, spanLabel, spaceLeft } from "../../shared/thought-visual";
import "./visuals.css";

const plain = (s: unknown) => (typeof s === "string" || typeof s === "number" ? String(s) : "");
const line = (n: number) => String(Number(n.toPrecision(8)));
const current = (data: Record<string, unknown>) => parent.postMessage(data, "*");

const Origin = defineComponent({
  name: "Origin",
  props: z.object({ index: z.number(), quote: z.string() }),
  component: ({ props }) => (
    <button
      type="button"
      className="tv-origin"
      title={props.quote}
      aria-label={"回到原文 " + props.quote}
      onClick={() => current({ miniApp: "locate", index: props.index })}
    >
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <path d="M3 4h14M3 9h4v6H3zM11 9h6M11 14h5" />
      </svg>
      <span>{props.quote}</span>
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <path d="M5 15 15 5M6 5h9v9" />
      </svg>
    </button>
  ),
});

const geometry = z.object({
  min: z.number(),
  max: z.number(),
  step: z.number(),
  size: z.number(),
  clock: z.boolean(),
  unit: z.string(),
});
const Outcome = defineComponent({
  name: "Outcome",
  props: z.object({ title: z.string(), detail: z.string().optional() }),
  component: function OutcomeView({ props }) {
    const title = plain(props.title),
      detail = plain(props.detail);
    return (
      <div className="tv-outcome" role="status" aria-atomic="true">
        <strong>{title}</strong>
        {detail && <div>{detail}</div>}
      </div>
    );
  },
});

const Measured = defineComponent({
  name: "Measured",
  props: z.object({ start: z.number(), span: geometry, need: z.number(), title: z.string(), detail: z.string().optional() }),
  component: ({ props }) => (
    <div className="tv-outcome" role="status" aria-atomic="true">
      <strong>{availableRange(props.span, props.start, props.need)}</strong>
      <div>{spaceLeft(props.span, props.start)}</div>
    </div>
  ),
});

function ForkLines({ count, active }: { count: number; active: number }) {
  return (
    <svg className="tv-links" aria-hidden="true" width="100%" height="26" viewBox="0 0 300 26" preserveAspectRatio="none">
      {Array.from({ length: count }, (_, i) => {
        const x = ((i + 0.5) * 300) / count;
        return (
          <path
            key={i}
            d={"M" + x + " 0 V4 Q" + x + " 12 " + (x + (x < 150 ? 8 : x > 150 ? -8 : 0)) + " 12 H150 V17"}
            className={active === i ? "is-used" : ""}
            vectorEffect="non-scaling-stroke"
          />
        );
      })}
      <path className="is-used" d="M150 16v8m-4-4 4 4 4-4" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

const Fork = defineComponent({
  name: "Fork",
  props: z.object({ value: reactive(z.string()), options: z.array(z.string()), label: z.string(), notes: z.array(z.string()) }),
  component: function ForkView({ props, statementId }) {
    const field = useStateField(statementId || props.label, props.value);
    const group = useId();
    const opts = props.options;
    const active = opts.indexOf(field.value);
    const stack = opts.length > 3 || opts.some((x) => x.length > 12) || props.notes.some((x) => x.length > 17);
    return (
      <fieldset className={"tv-fork" + (stack ? " tv-stack" : "")}>
        <legend>{props.label}</legend>
        <div className="tv-choices">
          {opts.map((choice, i) => (
            <label key={choice} className={active === i ? "is-picked" : ""}>
              <input type="radio" name={group} checked={active === i} onChange={() => field.setValue(choice)} />
              <span className="tv-stem">
                <svg aria-hidden="true" viewBox="0 0 16 16">
                  <circle cx="8" cy="8" r="6" />
                  {active === i && <path d="m5.2 8 1.9 2 3.8-4.2" />}
                </svg>
                <span>{choice}</span>
              </span>
              {props.notes[i] && <span className="tv-note">{props.notes[i]}</span>}
            </label>
          ))}
        </div>
        <ForkLines count={stack ? 1 : opts.length} active={stack ? 0 : active} />
      </fieldset>
    );
  },
});

const Movable = defineComponent({
  name: "Movable",
  props: z.object({
    value: reactive(z.number()),
    label: z.string(),
    range: geometry,
  }),
  component: function MovableView({ props, statementId }) {
    const field = useStateField(statementId || props.label, props.value);
    const range = props.range;
    const { min, max, size, step, clock, unit } = range;
    const width = max - min;
    const start = snap(range, Number(field.value));
    const end = start + size;
    const description = spanLabel(range, start);
    const largest = snap(range, max);
    const labels = [min, (min + max) / 2, max];
    const change = (n: number) => field.setValue(snap(range, n));
    const free = [start - min, Math.max(0, max - end)];
    const parts = [free[0], size, free[1]];
    const segments = parts.map((n, i) => {
      const piece = n / width;
      const text = i === 1 ? "↔" : line(n) + (clock ? " h" : unit);
      return (
        <span key={i} className={i === 1 ? "tv-drag" : "tv-space"} style={{ width: piece * 100 + "%" }}>
          {piece >= 0.15 && <span>{text}</span>}
        </span>
      );
    });
    return (
      <div className="tv-movable">
        <div className="tv-cap">
          <span>{props.label}</span>
          <strong>{description}</strong>
        </div>
        <div className="tv-ticks" aria-hidden="true">
          {labels.map((n) => (
            <span key={n}>{endpoint(n, clock)}</span>
          ))}
        </div>
        <div className="tv-rail" style={{ "--band": (size / width) * 100 + "%" }}>
          <div aria-hidden="true" className="tv-track">
            {segments}
          </div>
          <input
            type="range"
            aria-label={props.label}
            min={min}
            max={largest}
            step={step}
            aria-valuetext={description}
            value={start}
            onChange={(e) => change(e.target.valueAsNumber)}
          />
        </div>
        <div className="tv-step">
          <button
            type="button"
            aria-label={props.label + "向前移动一步"}
            disabled={start <= min}
            onClick={() => change(start - step)}
          >
            −
          </button>
          <span>{line(step) + (clock ? " 小时" : unit)} / 步</span>
          <button
            type="button"
            aria-label={props.label + "向后移动一步"}
            disabled={start >= largest}
            onClick={() => change(start + step)}
          >
            +
          </button>
        </div>
      </div>
    );
  },
});

const Flow = defineComponent({
  name: "Flow",
  props: z.object({ items: z.array(z.string()), active: z.number().optional() }),
  component: ({ props }) => {
    const names = Array.isArray(props.items) ? props.items.map(plain).slice(0, 5) : [];
    const stack = names.length > 3 || names.some((x) => x.length > 12);
    return (
      <ol className={"tv-path" + (stack ? " tv-column" : "")}>
        {names.map((text, i) => (
          <li key={i} aria-current={i === props.active ? "step" : undefined}>
            {i > 0 && (
              <svg aria-hidden="true" className="tv-arrow" viewBox="0 0 24 14">
                <path d="M2 7h19m-5-5 5 5-5 5" />
              </svg>
            )}
            <div>
              <svg aria-hidden="true" viewBox="0 0 74 48">
                <g transform="matrix(1 .22 -.46 .72 19 4)">
                  <path className="tv-depth" d="M0 36l2 3h49l-2-3zM49 0l2 3v36l-2-3z" />
                  <path className="tv-sheet" d="M0 0h49v36H0z" />
                  <path d="M8 8h16M8 15h32M8 22h23M8 29h28" />
                  {i === props.active && <path className="tv-emphasis" d="M4 13h41v5H4z" />}
                </g>
              </svg>
              <span>{text}</span>
            </div>
          </li>
        ))}
      </ol>
    );
  },
});

const Bars = defineComponent({
  name: "Bars",
  props: z.object({ labels: z.array(z.string()), values: z.array(z.number()), unit: z.string().optional() }),
  component: ({ props }) => {
    const values = Array.isArray(props.values) ? props.values.slice(0, 8) : [];
    if (!values.length || !Array.isArray(props.labels) || values.length !== props.labels.length || !values.every(Number.isFinite))
      return null;
    const lo = Math.min(0, ...values),
      hi = Math.max(0, ...values),
      extent = hi - lo || 1;
    return (
      <div className="tv-bars">
        {values.map((n, i) => (
          <div key={i}>
            <div className="tv-cap">
              <span>{plain(props.labels[i])}</span>
              <strong>{line(n) + plain(props.unit)}</strong>
            </div>
            <div className="tv-scale">
              <div
                style={{ marginLeft: ((Math.min(0, n) - lo) / extent) * 100 + "%", width: (Math.abs(n) / extent) * 100 + "%" }}
              />
            </div>
          </div>
        ))}
      </div>
    );
  },
});

const Handle = defineComponent({
  name: "Handle",
  props: z.object({
    x: reactive(z.number()),
    y: reactive(z.number()),
    horizontal: z.array(z.number()),
    vertical: z.array(z.number()),
    r: z.number(),
    paint: z.string(),
  }),
  component: function HandleView({ props }) {
    const key = useId();
    const x = useStateField(key + "x", props.x);
    const y = useStateField(key + "y", props.y);
    const position = ([, , , base, factor]: number[], value: number) => base + factor * value;
    const inverse = ([min, max, step, base, factor]: number[], value: number) =>
      snap({ min, max, step, size: 0, clock: false, unit: "" }, (value - base) / factor);
    const move = (e: PointerEvent<SVGGElement>) => {
      const transform = e.currentTarget.getScreenCTM();
      if (!transform || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
      const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(transform.inverse());
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return;
      x.setValue(inverse(props.horizontal, p.x));
      y.setValue(inverse(props.vertical, p.y));
    };
    const cx = position(props.horizontal, x.value),
      cy = position(props.vertical, y.value);
    const tint = fg(props.paint) ?? "var(--tv-accent)";
    return (
      <g
        className="tv-point"
        onPointerMove={move}
        onPointerDown={(e) => {
          if (e.isPrimary && e.button === 0) e.currentTarget.setPointerCapture(e.pointerId);
        }}
      >
        <circle cx={cx} cy={cy} r={Math.max(16, props.r + 5)} fill="transparent" />
        <circle cx={cx} cy={cy} r={props.r + 4} fill="none" stroke="var(--tv-accent)" strokeDasharray="3 3" />
        <circle cx={cx} cy={cy} r={props.r} fill={tint} stroke="var(--tv-accent)" />
      </g>
    );
  },
});

const sameList = defineFunction({
  name: "SameList",
  description: "Ordered primitive arrays with the same elements",
  params: z.object({ left: z.array(z.unknown()), right: z.array(z.unknown()) }),
  returns: z.boolean(),
  fn: ({ left, right }) => left.length === right.length && left.every((item, i) => item === right[i]),
});
const safe = new Set(
  "Col Row Grid Card Text Caption Title Badge Divider Table Chart RadioGroup Select Checkbox Input Slider Svg Rect Line Circle Ellipse Path Polygon SvgText G".split(
    " ",
  ),
);
export const thoughtLibrary = createLibrary({
  root: "Col",
  components: [...baseComponents.filter((c) => safe.has(c.name)), Origin, Fork, Movable, Flow, Bars, Handle, Outcome, Measured],
  functions: [...functions.filter((f) => f.name === "Clamp"), sameList],
});

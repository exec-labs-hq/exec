/**
 * Board glyphs: the lane status marks and the card's checklist ring.
 *
 * These are inline SVG rather than Astryx `Icon` because the icon set has no
 * progress-ring family, and a lane's meaning is carried by how full its ring is.
 * Every stroke uses `currentColor`, so tone comes from the parent's text color
 * token and no palette is defined here.
 */
import type { PlanPriority, PlanStatus, SubPlanStatus } from "../../shared/plan-types.js";
import { type PlanDisplayStatus } from "./plan-ui.js";
import { Icon } from "@astryxdesign/core/Icon";
import type { IconType } from "@astryxdesign/core/Icon";
import { Tooltip } from "@astryxdesign/core/Tooltip";
import {
  AgentMarkGlyph,
  HumanMarkGlyph,
  PriorityHighGlyph,
  PriorityLowGlyph,
  PriorityMediumGlyph,
  PriorityNoneGlyph,
  PriorityUrgentGlyph,
} from "../../shared/icons.js";
import type { PlanProgress } from "./plan-card-data.js";
import { subPlanTone } from "./plan-ui.js";

/** Tailwind text-color class per lane, so the glyph is the only colored thing
 *  in a lane header. */
export function planStatusTone(status: PlanDisplayStatus): string {
  switch (status) {
    case "blocked":
      return "text-danger";
    case "in_progress":
      return "text-act";
    case "review":
    case "done":
      return "text-success";
    default:
      return "text-muted-foreground";
  }
}

/**
 * A 14px status mark. Working states fill clockwise, Done closes with a check,
 * and Blocked is struck through. The fill level
 * encodes lifecycle position, so the lane is readable without color.
 */
export function PlanStatusGlyph({
  status,
  className = "",
}: {
  status: PlanStatus | "draft";
  className?: string;
}): React.JSX.Element {
  const displayStatus: PlanDisplayStatus | "draft" = status === "backlog" || status === "planning"
    ? "in_progress"
    : status;
  const common = {
    viewBox: "0 0 14 14",
    width: 14,
    height: 14,
    fill: "none" as const,
    "aria-hidden": true,
    focusable: "false" as const,
    className: `shrink-0 ${planStatusTone(displayStatus)} ${className}`.trim(),
  };

  switch (displayStatus) {
    case "draft":
      return (
        <svg {...common}>
          <circle cx="7" cy="7" r="5.25" stroke="currentColor" strokeWidth="1.5" opacity="0.55" />
        </svg>
      );
    case "in_progress":
      return (
        <svg {...common}>
          <circle cx="7" cy="7" r="5.25" stroke="currentColor" strokeWidth="1.5" opacity="0.4" />
          {/* Half fill, drawn as a wedge so it reads at 14px. */}
          <path d="M7 3.25A3.75 3.75 0 0 1 7 10.75Z" fill="currentColor" />
        </svg>
      );
    case "review":
      return (
        <svg {...common}>
          <circle cx="7" cy="7" r="5.25" stroke="currentColor" strokeWidth="1.5" opacity="0.4" />
          <path d="M7 3.25a3.75 3.75 0 1 1-2.65 6.4L7 7Z" fill="currentColor" />
        </svg>
      );
    case "done":
      return (
        <svg {...common}>
          <circle cx="7" cy="7" r="5.75" fill="currentColor" />
          <path
            d="M4.6 7.15 6.3 8.8l3.1-3.4"
            stroke="var(--background)"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "blocked":
    default:
      return (
        <svg {...common}>
          <circle cx="7" cy="7" r="5.25" stroke="currentColor" strokeWidth="1.5" />
          <path d="M4.6 7h4.8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      );
  }
}

const RING_TONE: Record<PlanProgress["tone"], string> = {
  success: "text-success",
  act: "text-act",
  danger: "text-danger",
  muted: "text-muted-foreground",
};

const PRIORITY_GLYPH: Record<PlanPriority, IconType> = {
  none: PriorityNoneGlyph,
  low: PriorityLowGlyph,
  medium: PriorityMediumGlyph,
  high: PriorityHighGlyph,
  urgent: PriorityUrgentGlyph,
};

const PRIORITY_TONE: Record<PlanPriority, string> = {
  none: "text-muted-foreground",
  low: "text-agent",
  medium: "text-act",
  high: "text-act",
  urgent: "text-danger",
};

/** Priority keeps a distinct shape and a semantic tone, so urgency is never
 *  carried by color alone. */
export function PlanPriorityGlyph({
  priority,
  size = "xsm",
}: {
  priority: PlanPriority;
  size?: "xsm" | "sm";
}): React.JSX.Element {
  return (
    <span aria-hidden="true" className={PRIORITY_TONE[priority]}>
      <Icon icon={PRIORITY_GLYPH[priority]} size={size} color="inherit" />
    </span>
  );
}

/**
 * A 12px checklist ring for the card footer.
 *
 * No digit sits inside: at 12px a number is unreadable, and the ring exists to
 * be glanceable. The exact count is exposed through the shared Tooltip on hover
 * and keyboard focus, and the card's own `aria-label` repeats it.
 */
export function SubPlanProgressRing({
  progress,
}: {
  progress: PlanProgress;
}): React.JSX.Element {
  const radius = 4.75;
  const circumference = 2 * Math.PI * radius;
  const filled = circumference * Math.min(1, Math.max(0, progress.fraction));

  return (
    <Tooltip content={progress.label} hasHoverIndication={false}>
      <span
        role="img"
        tabIndex={0}
        aria-label={progress.label}
        onKeyDown={(event) => event.stopPropagation()}
        className={`inline-flex shrink-0 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70 ${RING_TONE[progress.tone]}`}
      >
        <svg viewBox="0 0 12 12" width={12} height={12} fill="none" focusable="false" aria-hidden="true">
          <circle cx="6" cy="6" r={radius} stroke="currentColor" strokeWidth="1.5" opacity="0.25" />
          {filled > 0 && (
            <circle
              cx="6"
              cy="6"
              r={radius}
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeDasharray={`${filled} ${circumference - filled}`}
              /* Start the arc at 12 o'clock instead of 3 o'clock. */
              transform="rotate(-90 6 6)"
            />
          )}
        </svg>
      </span>
    </Tooltip>
  );
}

/**
 * A 13px checklist mark. Todo is hollow, in-progress is half filled, done
 * closes with a check, blocked is struck through - the same fill language the
 * lane glyph uses, so a row reads the same way in either place.
 */
export function SubPlanStatusGlyph({
  status,
  align = "text",
}: {
  status: SubPlanStatus;
  /**
   * `text` nudges the mark down 1px to sit on the cap height of the first line
   * beside it, which is right in a wrapping checklist row. `center` removes the
   * nudge for a single-line row that is already vertically centred, where the
   * same nudge reads as a misalignment.
   */
  align?: "text" | "center";
}): React.JSX.Element {
  const common = {
    viewBox: "0 0 14 14",
    width: 13,
    height: 13,
    fill: "none" as const,
    "aria-hidden": true,
    focusable: "false" as const,
    className: `${align === "text" ? "mt-[1px] " : ""}shrink-0 ${subPlanTone(status)}`,
  };
  switch (status) {
    case "done":
      return (
        <svg {...common}>
          <circle cx="7" cy="7" r="5.75" fill="currentColor" />
          <path
            d="M4.6 7.15 6.3 8.8l3.1-3.4"
            stroke="var(--background)"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "in_progress":
      return (
        <svg {...common}>
          <circle cx="7" cy="7" r="5.25" stroke="currentColor" strokeWidth="1.5" opacity="0.4" />
          <path d="M7 3.25A3.75 3.75 0 0 1 7 10.75Z" fill="currentColor" />
        </svg>
      );
    case "blocked":
      return (
        <svg {...common}>
          <circle cx="7" cy="7" r="5.25" stroke="currentColor" strokeWidth="1.5" />
          <path d="M4.6 7h4.8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      );
    default:
      return (
        <svg {...common}>
          <circle cx="7" cy="7" r="5.25" stroke="currentColor" strokeWidth="1.5" opacity="0.55" />
        </svg>
      );
  }
}

/**
 * Who authored a mark. Replaces the `◆` / `◇` text glyphs, which rendered
 * differently on every machine because they depend on the installed font.
 */
export function PlanAuthorMark({ source }: { source: "human" | "ai" }): React.JSX.Element {
  return (
    <span aria-hidden="true" className="shrink-0 text-muted-foreground">
      <Icon icon={source === "ai" ? AgentMarkGlyph : HumanMarkGlyph} size="xsm" color="inherit" />
    </span>
  );
}

import { expect, it } from "vitest";
import { hostFixture } from "./fixtures";

it("selects a non-overlapping motion track or creates a new overlay motion track when place.track is omitted", async () => {
  const fx = await hostFixture();

  // First backdrop spans frames 0..180 on the initial motion track.
  const first = (await fx.call("tool.call", {
    actor: "agent:mcp:test",
    tool: "video_motion_write",
    args: {
      from_block: "bg-night",
      place: { start: 0, dur: 180 },
    },
  })) as { clip: { id: string; track: string } };
  expect(first.clip.id).toBeTruthy();

  // Second overlay placed at 30..120 without specifying `place.track` overlaps [0..180] on track 1,
  // so it must land on an existing free motion track or auto-create a second motion track.
  const second = (await fx.call("tool.call", {
    actor: "agent:mcp:test",
    tool: "video_motion_write",
    args: {
      from_block: "title-kinetic",
      params: { text: "OrbitAI 2.0" },
      place: { start: 30, dur: 90 },
    },
  })) as { clip: { id: string; track: string; start: number; dur: number } };

  expect(second.clip.id).toBeTruthy();
  expect(second.clip.track).not.toBe(first.clip.track);
  expect(second.clip.start).toBe(30);
  expect(second.clip.dur).toBe(90);

  // Third overlay placed at 130..170 without `place.track` fits cleanly on the second motion track!
  const third = (await fx.call("tool.call", {
    actor: "agent:mcp:test",
    tool: "video_motion_write",
    args: {
      from_block: "transition-wipe-bar",
      place: { start: 130, dur: 40 },
    },
  })) as { clip: { id: string; track: string } };

  expect(third.clip.track).toBe(second.clip.track);
});

it("normalizes outer op.dur and inner clip.start on video_timeline_edit place ops", async () => {
  const fx = await hostFixture();
  const setup = (await fx.call("tool.call", {
    actor: "agent:mcp:test",
    tool: "video_timeline_edit",
    args: { ops: [{ op: "track_add", id: "t_cap", kind: "caption", name: "Captions" }] },
  })) as { applied: number };
  expect(setup.applied).toBe(1);

  const res = (await fx.call("tool.call", {
    actor: "agent:mcp:test",
    tool: "video_timeline_edit",
    args: {
      ops: [
        {
          op: "place",
          track: "t_cap",
          start: 15,
          dur: 60,
          clip: {
            type: "caption",
            style: "karaoke",
            position: "bottom",
            words: [{ ms: 0, dur: 500, text: "Ship" }],
          },
        },
        {
          op: "place",
          track: "t_cap",
          clip: {
            type: "caption",
            start: 90,
            dur: 45,
            style: "pop",
            position: "bottom",
            words: [{ ms: 0, dur: 400, text: "Fast" }],
          },
        },
      ],
    },
  })) as { applied?: number; error?: unknown };
  expect(res.error).toBeUndefined();
  expect(res.applied).toBe(2);
});

import { AGENT_RELAY_BLOCK } from './agent-relay/entry.js';
import { AURORA_CURTAIN_BLOCK } from './aurora-curtain/entry.js';
import { BAR_CHART_BLOCK } from './bar-chart/entry.js';
import { BG_MESH_BLOCK } from './bg-mesh/entry.js';
import { BG_NIGHT_BLOCK } from './bg-night/entry.js';
import { CALLOUT_RING_BLOCK } from './callout-ring/entry.js';
import { CARD_PROMPT_BLOCK } from './card-prompt/entry.js';
import { CHAT_THREAD_BLOCK } from './chat-thread/entry.js';
import { EDITABLE_SCENE_BLOCK } from './editable-scene.js';
import { END_CARD_BLOCK } from './end-card/entry.js';
import { FLIGHT_PATH_BLOCK } from './flight-path/entry.js';
import { GLASS_SHARD_TITLE_BLOCK } from './glass-shard-title/entry.js';
import { GRAPH_FLOW_BLOCK } from './graph-flow/entry.js';
import { INTERFACE_SHOWCASE_BLOCK } from './interface-showcase/entry.js';
import { LOGO_STING_BLOCK } from './logo-sting/entry.js';
import { LOWER_THIRD_BAR_BLOCK } from './lower-third-bar/entry.js';
import { PROGRESS_BAR_BLOCK } from './progress-bar/entry.js';
import { QUOTE_CARD_BLOCK } from './quote-card/entry.js';
import { STAT_COUNTUP_BLOCK } from './stat-countup/entry.js';
import { TITLE_KINETIC_BLOCK } from './title-kinetic/entry.js';
import { TITLE_STACK_BLOCK } from './title-stack/entry.js';
import { TRANSITION_WIPE_BAR_BLOCK } from './transition-wipe-bar/entry.js';
import type { BlockDefinition } from './types.js';
import { UI_DEMO_BLOCK } from './ui-demo/entry.js';

export const ALL_BLOCK_DEFINITIONS: readonly BlockDefinition[] = [
  TITLE_KINETIC_BLOCK,
  TITLE_STACK_BLOCK,
  LOWER_THIRD_BAR_BLOCK,
  STAT_COUNTUP_BLOCK,
  BAR_CHART_BLOCK,
  QUOTE_CARD_BLOCK,
  LOGO_STING_BLOCK,
  END_CARD_BLOCK,
  UI_DEMO_BLOCK,
  CALLOUT_RING_BLOCK,
  TRANSITION_WIPE_BAR_BLOCK,
  PROGRESS_BAR_BLOCK,
  BG_MESH_BLOCK,
  BG_NIGHT_BLOCK,
  CARD_PROMPT_BLOCK,
  GRAPH_FLOW_BLOCK,
  CHAT_THREAD_BLOCK,
  INTERFACE_SHOWCASE_BLOCK,
  FLIGHT_PATH_BLOCK,
  GLASS_SHARD_TITLE_BLOCK,
  AURORA_CURTAIN_BLOCK,
];

// Full compositions also resolve through the clip pipeline for existing projects and agent recipes.
export const COMPOSITION_BLOCKS: readonly BlockDefinition[] = [
  AGENT_RELAY_BLOCK,
];

export const RETIRED_COMPOSITION_IDS: Record<string, true> = {
  'agent-relay': true,
};

export const BLOCK_MAP = new Map<string, BlockDefinition>(
  [...ALL_BLOCK_DEFINITIONS, ...COMPOSITION_BLOCKS, EDITABLE_SCENE_BLOCK].map((entry) => [
    entry.meta.id,
    entry,
  ]),
);

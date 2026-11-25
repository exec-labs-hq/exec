import type { TemplateDefinition } from './types.js';

const INK = '#2b1d63';
const VIOLET = '#7c5cff';

/** Soft pastel films: overlay blocks on a mesh backdrop, wipes on the cuts. */
export const LIGHT_TEMPLATES: readonly TemplateDefinition[] = [
  {
    id: 'agent-platform',
    name: 'Agent platform',
    blurb: 'An agents product film: connected apps feed an agent, a prompt builds a plan, a chat answers with sources.',
    aspect: '16:9',
    durationMs: 30000,
    music: {
      prompt: 'Uplifting modern corporate electronic, 104 BPM, bright arpeggios, warm pads, steady kick, instrumental, builds to a confident finish',
      lengthS: 32,
    },
    scenes: [
      { track: 'backdrop', block: 'bg-mesh', atMs: 0, durMs: 30000 },
      {
        track: 'main',
        block: 'title-kinetic',
        atMs: 0,
        durMs: 3200,
        params: { text: 'Agents that know your work', color: INK, accent: VIOLET, size: 112 },
      },
      {
        track: 'main',
        block: 'graph-flow',
        atMs: 3200,
        durMs: 8200,
        params: { hub: 'Agents', nodes: 'Slack\nDrive\nJira\nSalesforce\nNotion\nGitHub', accent: VIOLET },
      },
      {
        track: 'main',
        block: 'card-prompt',
        atMs: 11400,
        durMs: 7600,
        params: {
          prompt: 'Build an agent that preps every customer call',
          title: 'Call prep agent',
          lines: 'Pulls the account history\nSummarizes open tickets\nDrafts three talking points',
          accent: VIOLET,
        },
      },
      {
        track: 'main',
        block: 'chat-thread',
        atMs: 19000,
        durMs: 8500,
        params: {
          title: 'Call prep',
          messages:
            'you: Prep me for the Acme renewal call\nai: Acme renewed twice, has two open tickets and asked about SSO last week. Lead with the roadmap. | Salesforce, Jira, Slack',
          accent: VIOLET,
        },
      },
      {
        track: 'main',
        block: 'title-kinetic',
        atMs: 27500,
        durMs: 2500,
        params: { text: 'Work, finally in one place', color: INK, accent: VIOLET, size: 100 },
      },
      ...[3000, 11200, 18800, 27300].map((atMs) => ({
        track: 'accent' as const,
        block: 'transition-wipe-bar',
        atMs,
        durMs: 600,
        params: { color: VIOLET, direction: 'right' },
      })),
    ],
  },
  {
    id: 'assistant-intro',
    name: 'Assistant intro',
    blurb: 'A soft pastel product intro: a prompt becomes a result card, then proof and a wipe-led close.',
    aspect: '16:9',
    durationMs: 18000,
    music: {
      prompt: 'Warm optimistic light electronic, 100 BPM, soft pads and plucks, gentle build, instrumental',
      lengthS: 20,
    },
    scenes: [
      { track: 'backdrop', block: 'bg-mesh', atMs: 0, durMs: 18000 },
      {
        track: 'main',
        block: 'title-kinetic',
        atMs: 0,
        durMs: 3000,
        params: { text: 'Your work, understood', color: INK, accent: VIOLET, size: 120 },
      },
      {
        track: 'main',
        block: 'card-prompt',
        atMs: 3000,
        durMs: 8000,
        params: {
          prompt: 'Plan next week for the launch team',
          title: 'Launch week',
          lines: 'Mon: align product, design and sales\nWed: ship the beta to 200 teams\nFri: share results with customers',
          accent: VIOLET,
        },
      },
      {
        track: 'main',
        block: 'stat-countup',
        atMs: 11000,
        durMs: 3200,
        params: { value: 4, suffix: ' hrs', label: 'saved every week', decimals: 0, color: '#c9b8ff' },
      },
      {
        track: 'main',
        block: 'title-kinetic',
        atMs: 14200,
        durMs: 3800,
        params: { text: 'Work, finally in one place', color: INK, accent: VIOLET, size: 112 },
      },
      ...[2700, 10700, 13900].map((atMs) => ({
        track: 'accent' as const,
        block: 'transition-wipe-bar',
        atMs,
        durMs: 600,
        params: { color: VIOLET, direction: 'right' },
      })),
    ],
  },
  {
    id: 'feature-spotlight',
    name: 'Feature spotlight',
    blurb: 'Three features as a stacked title, a callout card and a closing line over a pastel field.',
    aspect: '16:9',
    durationMs: 15000,
    music: {
      prompt: 'Bright confident pop-electronic, 110 BPM, bouncy bass, light claps, instrumental',
      lengthS: 16,
    },
    scenes: [
      { track: 'backdrop', block: 'bg-mesh', atMs: 0, durMs: 15000, params: { bg: '#e8f0ff', accent: '#b9d0ff', warm: '#ffe8d6' } },
      {
        track: 'main',
        block: 'title-stack',
        atMs: 0,
        durMs: 4000,
        params: { lines: 'FASTER DRAFTS\nCLEANER HANDOFFS\nONE SOURCE OF TRUTH', color: '#14305f', accent: '#3b82f6' },
      },
      {
        track: 'main',
        block: 'card-prompt',
        atMs: 4000,
        durMs: 7500,
        params: {
          prompt: 'Summarize the customer feedback',
          title: 'What customers said',
          lines: 'Setup takes minutes, not days\nHandoffs feel effortless',
          accent: '#3b82f6',
        },
      },
      {
        track: 'main',
        block: 'title-kinetic',
        atMs: 11500,
        durMs: 3500,
        params: { text: 'Start with what you already have', color: '#14305f', accent: '#3b82f6', size: 100 },
      },
      { track: 'accent', block: 'progress-bar', atMs: 0, durMs: 15000, params: { color: '#3b82f6', position: 'bottom' } },
    ],
  },
];

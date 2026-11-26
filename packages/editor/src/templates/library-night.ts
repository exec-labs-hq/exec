import type { TemplateDefinition } from './types.js';

/** Dark, high-contrast films: full-frame cards over a night backdrop, one accent color. */
export const NIGHT_TEMPLATES: readonly TemplateDefinition[] = [
  {
    id: 'launch-film',
    name: 'Launch film',
    blurb: 'A fast dark release film: bold type, one stat, a quote and an end card.',
    aspect: '16:9',
    durationMs: 15000,
    music: {
      prompt: 'Driving cinematic electronic, 120 BPM, pulsing bass, rising energy with one lift, instrumental',
      lengthS: 16,
    },
    scenes: [
      { track: 'backdrop', block: 'bg-night', atMs: 0, durMs: 8500 },
      {
        track: 'main',
        block: 'title-stack',
        atMs: 0,
        durMs: 3500,
        params: { lines: 'BUILT FOR SPEED\nMADE TO LAST', color: '#f8fafc', accent: '#ff5a1f' },
      },
      {
        track: 'main',
        block: 'stat-countup',
        atMs: 3500,
        durMs: 3000,
        params: { value: 3, suffix: 'x', label: 'faster than last year', decimals: 0, color: '#ff5a1f' },
      },
      {
        track: 'main',
        block: 'title-kinetic',
        atMs: 6500,
        durMs: 2000,
        params: { text: 'See it in action', color: '#f8fafc', accent: '#ff5a1f', size: 112 },
      },
      { track: 'main', block: 'quote-card', atMs: 8500, durMs: 3500, params: { quote: 'It changed how our whole team ships.', author: 'Maya Lin, Head of Product', accent: '#ff5a1f' } },
      { track: 'main', block: 'end-card', atMs: 12000, durMs: 3000, params: { headline: 'Ready when you are', cta: 'Get started', url: 'example.com' } },
      ...[3200, 6200, 8200, 11700].map((atMs) => ({
        track: 'accent' as const,
        block: 'transition-wipe-bar',
        atMs,
        durMs: 600,
        params: { color: '#ff5a1f', direction: 'right' },
      })),
    ],
  },
  {
    id: 'data-story',
    name: 'Data story',
    blurb: 'A chart-led story: a headline, a bar chart, two big numbers and a close.',
    aspect: '16:9',
    durationMs: 16000,
    music: {
      prompt: 'Calm modern electronic, 95 BPM, warm synth pulses, subtle build, instrumental',
      lengthS: 18,
    },
    scenes: [
      { track: 'backdrop', block: 'bg-night', atMs: 0, durMs: 16000, params: { accent: '#22c55e', glow2: '#38bdf8' } },
      {
        track: 'main',
        block: 'title-kinetic',
        atMs: 0,
        durMs: 3000,
        params: { text: 'The year in numbers', color: '#f8fafc', accent: '#22c55e', size: 112 },
      },
      {
        track: 'main',
        block: 'bar-chart',
        atMs: 3000,
        durMs: 5000,
        params: { title: 'Teams onboarded', data: 'Q1:120\nQ2:310\nQ3:640\nQ4:1180', color: '#22c55e' },
      },
      {
        track: 'main',
        block: 'stat-countup',
        atMs: 8000,
        durMs: 3500,
        params: { value: 98.4, suffix: '%', label: 'on-time delivery', decimals: 1, color: '#22c55e' },
      },
      {
        track: 'main',
        block: 'stat-countup',
        atMs: 11500,
        durMs: 2700,
        params: { value: 12, suffix: 'k', label: 'active teams', decimals: 0, color: '#38bdf8' },
      },
      { track: 'main', block: 'end-card', atMs: 14200, durMs: 1800, params: { headline: 'Next year, twice as fast', cta: 'Read the report', url: 'example.com' } },
    ],
  },
  {
    id: 'vertical-teaser',
    name: 'Vertical teaser',
    blurb: 'A 9:16 social teaser: three punchy lines on a night field and a closing card.',
    aspect: '9:16',
    durationMs: 12000,
    music: {
      prompt: 'Punchy electronic pop, 124 BPM, tight kick, bright arps, instrumental',
      lengthS: 13,
    },
    scenes: [
      { track: 'backdrop', block: 'bg-night', atMs: 0, durMs: 9000, params: { accent: '#a855f7', glow2: '#f43f5e' } },
      { track: 'main', block: 'title-kinetic', atMs: 0, durMs: 2500, params: { text: 'Stop scrolling', color: '#f8fafc', accent: '#a855f7', size: 140 } },
      { track: 'main', block: 'title-kinetic', atMs: 2500, durMs: 2500, params: { text: 'This changes everything', color: '#f8fafc', accent: '#f43f5e', size: 120 } },
      { track: 'main', block: 'title-kinetic', atMs: 5000, durMs: 2500, params: { text: 'Ships today', color: '#f8fafc', accent: '#a855f7', size: 150 } },
      { track: 'main', block: 'stat-countup', atMs: 7500, durMs: 1500, params: { value: 10, suffix: 'x', label: 'faster', decimals: 0, color: '#f43f5e' } },
      { track: 'main', block: 'end-card', atMs: 9000, durMs: 3000, params: { headline: 'Try it now', cta: 'Link in bio', url: 'example.com' } },
      ...[2300, 4800, 7300, 8800].map((atMs) => ({
        track: 'accent' as const,
        block: 'transition-wipe-bar',
        atMs,
        durMs: 600,
        params: { color: '#a855f7', direction: 'up' },
      })),
    ],
  },
];

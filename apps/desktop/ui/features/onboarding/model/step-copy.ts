import type { OnboardingStepId } from './steps.js';

/** Title, description, and short bullet facts for an onboarding step. */
export interface StepCopy {
  title: string;
  description: string;
  points: readonly string[];
}

/** User-facing words for each step. Kept apart from layout so copy review is one file. */
export const STEP_COPY: Readonly<Record<OnboardingStepId, StepCopy>> = {
  welcome: {
    title: 'Welcome to Exec',
    description: 'Talk, type, and build with coding agents. Setup takes about two minutes.',
    points: [
      'Speak or dictate from any app on your Mac',
      'Antigravity, Claude Code, Codex, OpenCode, and more in one place',
      'Design, edit video, and plan beside your code',
    ],
  },
  permissions: {
    title: 'Allow access',
    description: 'macOS asks before Exec can hear you or notice the keys you hold. You can change these later in Settings.',
    points: [],
  },
  agents: {
    title: 'Set up a coding agent',
    description: 'Exec works through a coding agent. Install one, sign in, and send it a test request to see it answer.',
    points: [],
  },
  bot: {
    title: 'Name your bot',
    description: 'Name your bot and pick a look. Exec creates it when setup finishes, and voice, chats, and the work they start all happen under it.',
    points: [],
  },
  dictation: {
    title: 'Dictate anywhere',
    description: 'Hold the key, speak, and let go. Your words land in the box here, and into any app after setup.',
    points: [],
  },
  voice: {
    title: 'Talk to Exec',
    description: 'Hold the key, say hello, and let go. Exec puts your words in the box and answers out loud.',
    points: [],
  },
  hands_free: {
    title: 'Go hands-free',
    description: 'While holding the talk key, press Command beside it. Keep talking with no keys held, and press Escape to end.',
    points: [],
  },
  screen_practice: {
    title: 'Show Exec what you mean',
    description: 'Hold the talk key and mark a detail in the preview. Ask “What is this?” and let go to hear Exec explain it.',
    points: [],
  },
  projects: {
    title: 'Build in a project',
    description: 'Open a project and chat with a coding agent. The browser, terminal, and files sit beside the chat as tabs.',
    points: [
      'Pick the agent and model for each chat',
      'Preview your app in the built-in browser',
      'Review every change before you commit',
    ],
  },
  canvas: {
    title: 'Design on a canvas',
    description: 'Sketch screens and flows with an agent on an Exec Canvas, then turn the design into code.',
    points: [
      'Layers and an inspector for every frame',
      'Agents can draw, arrange, and generate images',
      'Canvases save with your project',
    ],
  },
  video: {
    title: 'Edit video',
    description: 'Cut, caption, and animate on a timeline. Ask an agent for a motion graphic, then fine-tune it yourself.',
    points: [
      'Tracks for video, music, and captions',
      'Motion blocks ready to drop in',
      'Export when it looks right',
    ],
  },
  plans: {
    title: 'Plan on a board',
    description: 'Plans move across a board from drafting to done, so you see what agents are building and what needs you.',
    points: [
      'Approve a plan before work starts',
      'Follow each checklist as it fills in',
      'Read reviews before you ship',
    ],
  },
  oss_keys: {
    title: 'Connect your API keys',
    description: 'Open-source mode runs with your own model keys. Add them now so live voice and dictation work during setup, or skip and configure them anytime in Settings > General.',
    points: [],
  },
  ready: { title: 'You are all set', description: 'Here is everything in Exec. Try them one by one, in any order.', points: [] },
};

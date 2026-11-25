import { buildTemplateOps, TEMPLATE_MUSIC_TRACK } from './build.js';
import { getTemplate, listTemplates } from './index.js';

const HEADER = `# Templates

Start from a template when the person wants a film that already looks designed.
A template is one \`video_timeline_edit\` batch for an empty timeline: it sets the size, adds the tracks and places every scene as a motion block, in one undo step.
Pick the closest one, send its batch, then change the words, colors and timing to fit the person's story.
Scene colors are set for the template's own look; when the project has a brand, change them to the brand colors with \`set\` ops.

1. Check the timeline is empty with \`video_timeline_read\`. Templates never merge into an existing cut.
2. Send the batch below, with the real canvas id.
3. Replace the placeholder words with \`set\` ops that change each clip's \`params\`; keep every line short enough to read in its scene.
4. When the template includes a music brief, generate it onto the \`${TEMPLATE_MUSIC_TRACK.id}\` track, starting at 0.
5. Run \`video_motion_check\` on the text-heavy scenes, \`video_timeline_verify\`, then \`video_timeline_look\` at each scene.
`;

/** The agent-facing page for the templates, generated so it can never drift from the library. */
export function renderTemplateGuide(): string {
  const parts = [HEADER];
  for (const meta of listTemplates()) {
    const ops = buildTemplateOps(getTemplate(meta.id)!);
    const seconds = Math.round(meta.durationMs / 1000);
    parts.push(
      `## ${meta.name} (\`${meta.id}\`, ${meta.aspect}, ${seconds} s)\n`,
      `${meta.blurb}`,
      ...(meta.music ? [`Music brief: ${meta.music.prompt}.\n`] : []),
      '```call',
      `video_timeline_edit ${JSON.stringify({ canvas: '<canvas>', ops })}`,
      '```\n',
    );
    if (meta.music) parts.push(
      '```call',
      `video_generate_audio ${JSON.stringify({ canvas: '<canvas>', kind: 'music', prompt: meta.music.prompt, params: { length_s: meta.music.lengthS }, place: { track: TEMPLATE_MUSIC_TRACK.id, start: 0 } })}`,
      '```\n',
    );
  }
  return `${parts.join('\n').trimEnd()}\n`;
}

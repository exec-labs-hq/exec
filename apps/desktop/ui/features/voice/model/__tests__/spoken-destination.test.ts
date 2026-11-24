import { expect, test, vi } from 'vitest';
import { spokenDestination } from '../spoken-destination.js';
import type { PersonalBotIdentity } from '../../../../platform/tauri/harness/personal-identity.js';

const bot: PersonalBotIdentity = {
  conversationId: 'b1', scopeId: 'personal', title: 'Research',
  harnessId: 'codex', modelId: 'gpt', appearance: { preset: 'teal', isDefault: true },
};
const project = { repositoryId: 'p1', repositoryName: 'Research', threadId: 't1' };

test('a bot/project name collision asks rather than selecting either', async () => {
  const lookup = vi.fn(async () => ({items:[bot],nextCursor:null}));
  const result = await spokenDestination({name:'Research'}, [project], lookup);
  expect(result.destination).toBeUndefined();
  expect(result.output.ok).toBe(false);
  expect(result.output.choices).toEqual([{kind:'bot',name:'Research'},{kind:'project',name:'Research'}]);
});

test('an explicit kind disambiguates and bot selection retains the exact owner', async () => {
  const lookup = vi.fn(async () => ({items:[bot],nextCursor:null}));
  expect((await spokenDestination({kind:'bot',name:'Research'}, [project], lookup)).destination)
    .toEqual({kind:'tasks',conversationId:'b1'});
  lookup.mockClear();
  expect((await spokenDestination({kind:'project',name:'Research'}, [project], lookup)).destination?.kind).toBe('project');
  expect(lookup).not.toHaveBeenCalled();
});

test('truncated matches never establish uniqueness and a missing bot never becomes New bot', async () => {
  const truncated = async () => ({items:[bot],nextCursor:'more'});
  expect((await spokenDestination({kind:'bot',name:'Research'}, [], truncated)).destination).toBeUndefined();
  const missing = vi.fn(async () => ({items:[],nextCursor:null}));
  expect((await spokenDestination({kind:'bot',name:'Missing'}, [], missing)).destination).toBeUndefined();
  expect(missing.mock.calls).toHaveLength(2);
});

test('a name that matches no bot is refused instead of creating one', async () => {
  const lookup = vi.fn(async () => ({items:[],nextCursor:null}));
  const result = await spokenDestination({name:'Tasks'}, [], lookup);
  expect(result.destination).toBeUndefined();
  expect(result.output.ok).toBe(false);
});

test('a bot named Personal is matched like any other name', async () => {
  const result = await spokenDestination({name:'Personal'}, [], async () => ({items:[{...bot,title:'Personal'}],nextCursor:null}));
  expect(result.destination).toEqual({ kind: 'tasks', conversationId: bot.conversationId });
  expect(result.output.ok).toBe(true);
});

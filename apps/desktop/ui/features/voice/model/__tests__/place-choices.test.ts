import { expect, test } from 'vitest';
import { TASKS_DESTINATION, type ProjectOption } from '../destination.js';
import { MAX_PLACES, MAX_PROJECT_PLACES, placeChoices, placeId, selectedPlaceId } from '../place-choices.js';

const project = (id: string, name = id, threadId: string | null = `t-${id}`): ProjectOption => ({ repositoryId: id, repositoryName: name, threadId });
const vox = { kind: 'project', repositoryId: 'vox', repositoryName: 'vox' } as const;

test('bots come first, then the projects voice can reach, in the order given', () => {
  const places = placeChoices([project('b'), project('a')], null, TASKS_DESTINATION);
  expect(places.map((place) => [place.id, place.name])).toEqual([['project:b', 'b'], ['project:a', 'a']]);
  expect(places[0]?.destination).toEqual({ kind: 'project', repositoryId: 'b', repositoryName: 'b' });
});

test('a project with no worktree is not offered, because voice would have to refuse it', () => {
  const places = placeChoices([project('a'), project('empty', 'empty', null)], null, TASKS_DESTINATION);
  expect(places.map((place) => place.id)).toEqual(['project:a']);
});

test('the open project and the current place are offered even without a worktree', () => {
  const projects = [project('open', 'open', null), project('now', 'now', null)];
  const places = placeChoices(projects, { repositoryId: 'open' }, { kind: 'project', repositoryId: 'now', repositoryName: 'now' });
  expect(places.map((place) => place.id)).toEqual(['project:open', 'project:now']);
});

test('the current place is always listed, even past the limit', () => {
  const many = Array.from({ length: 40 }, (_, n) => project(`p${n}`));
  const last = { kind: 'project', repositoryId: 'p39', repositoryName: 'p39' } as const;
  const places = placeChoices(many, null, last);
  expect(places).toHaveLength(MAX_PROJECT_PLACES);
  expect(places.at(-1)?.id).toBe('project:p39');
  expect(selectedPlaceId(places, last)).toBe('project:p39');
  expect(placeChoices(many, null, TASKS_DESTINATION)).toHaveLength(MAX_PROJECT_PLACES);
});

test('a name the shell would refuse is made plain, and an unreadable one is given a stand-in', () => {
  const places = placeChoices([project('a', 'two\nlines'), project('b', '  '), project('c', 'x'.repeat(200))], null, TASKS_DESTINATION);
  expect(places[0]?.name).toBe('twolines');
  expect(places[1]?.name).toBe('Untitled project');
  expect([...(places[2]?.name ?? '')]).toHaveLength(80);
  expect(places[2]?.name.endsWith('\u2026')).toBe(true);
});

test('an id the shell would refuse is left out instead of ending the call, and the current place is then not marked', () => {
  const long = 'x'.repeat(80);
  const dest = { kind: 'project', repositoryId: long, repositoryName: 'long' } as const;
  const places = placeChoices([project(long, 'long'), project('line\nbreak')], null, dest);
  expect(places).toEqual([]);
  expect(selectedPlaceId(places, dest)).toBeUndefined();
});

test('a repeated project is offered once', () => {
  expect(placeChoices([project('a'), project('a')], null, TASKS_DESTINATION).map((place) => place.id)).toEqual(['project:a']);
});

test('the current place is marked by its id', () => {
  const places = placeChoices([project('vox')], null, vox);
  expect(selectedPlaceId(places, vox)).toBe(placeId(vox));
  expect(selectedPlaceId(places, TASKS_DESTINATION)).toBeUndefined();
});


test('bots have independent capacity and keep an off-page selection alongside thirty-one projects', () => {
  const projects = Array.from({length: 40}, (_, n) => project(`p${n}`));
  const bots = Array.from({length: 30}, (_, n) => ({conversationId: `b${n}`, title: `Bot ${n}`, appearance: {preset: 'teal' as const, isDefault: true}}));
  const destination = {kind: 'tasks' as const, conversationId: 'b29'};
  const places = placeChoices(projects, null, destination, bots);
  expect(places).toHaveLength(MAX_PLACES);
  expect(places.filter(place => place.kind === 'project')).toHaveLength(31);
  expect(places.filter(place => place.kind === 'bot')).toHaveLength(16);
  expect(places.find(place => place.id === selectedPlaceId(places, destination))?.appearance).toBe('teal');
  expect(places[15]?.id).toBe('personal:b29');
});

test('normalizes a malformed runtime bot appearance preset to the standard face', () => {
  const malformed = [{ conversationId: 'b1', title: 'Bot 1', appearance: { preset: 'invalid' as never, isDefault: false } }];
  const places = placeChoices([], null, TASKS_DESTINATION, malformed);
  expect(places.find(place => place.id === 'personal:b1')?.appearance).toBe('slate');
});

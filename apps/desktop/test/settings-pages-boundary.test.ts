import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string): string => readFileSync(new URL(`../ui/${path}`, import.meta.url), 'utf8');

test('Usage and Privacy Settings pages have final owners', () => {
  const usagePage = read('features/settings/components/UsageSettingsPage.tsx');
  const usageOverview = read('features/settings/components/UsageSettingsOverview.tsx');
  const privacyPage = read('features/settings/components/PrivacyDataSettingsPage.tsx');
  const privacyController = read('features/settings/components/usePrivacyDataSettings.ts');
  const sectionContent = read('features/settings/components/SettingsSectionContent.tsx');

  for (const [path, source] of [
    ['features/settings/components/UsageSettingsPage.tsx', usagePage],
    ['features/settings/components/UsageSettingsOverview.tsx', usageOverview],
    ['features/settings/components/PrivacyDataSettingsPage.tsx', privacyPage],
    ['features/settings/components/usePrivacyDataSettings.ts', privacyController],
  ] as const) {
    assert.ok(source.split('\n').length < 200, `${path} must remain bounded`);
    assert.doesNotMatch(source, /console\//, `${path} must not depend on Console`);
    assert.doesNotMatch(source, /shared\/ipc/, `${path} must not depend on the retired facade`);
  }

  assert.match(sectionContent, /from '\.\/UsageSettingsPage\.js'/);
  assert.match(sectionContent, /from '\.\/PrivacyDataSettingsPage\.js'/);
  assert.match(usagePage, /loading\?: boolean/);
  assert.match(usageOverview, /from '@astryxdesign\/core\/Skeleton'/);
  assert.match(privacyController, /Promise\.all\(\[/);
  assert.match(privacyController, /Could not load data-sharing preferences\. Try again\./);
  assert.match(privacyPage, /Help improve Exec with/);
  assert.match(privacyPage, /isActionLoading=\{state\.saving\}/);
});

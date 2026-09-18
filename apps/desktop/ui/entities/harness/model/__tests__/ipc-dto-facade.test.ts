import { expect, expectTypeOf, test } from 'vitest';
import { CONVERSATION_PAGE_SIZE } from '../conversation.js';
import type {
  ConversationListActivity,
  ConversationListItem,
  ConversationListPage,
  HarnessConversationBinding,
  HarnessConversationSnapshot,
} from '../conversation.js';
import type {
  HarnessContentBlock,
  HarnessContentBlockPage,
  HarnessContentBlockStorage,
  SafeContentTarget,
} from '../content.js';
import type { HarnessLedgerItem, HarnessLedgerTurn, HarnessSubagentTask } from '../ledger.js';
import { TASK_PAGE_SIZE } from '../tasks.js';
import type { TaskPage, TaskState, TaskSummary } from '../tasks.js';
import type { HarnessArtifactRange, ItemArtifactSummary } from '../artifacts.js';
import type { HarnessInventory } from '../inventory.js';
import type {
  HarnessPersistenceFailure,
  HarnessStorageHealthState,
  PastedTextAttachmentInput,
} from '../lifecycle.js';
import type { TranscriptIntegrityReport } from '../transcript-integrity.js';
import {
  listCurrentHarnessConversations,
  listHarnessConversationPage,
  openHarnessConversation,
} from '../../../../platform/tauri/harness/conversations.js';
import {
  getHarnessItemContentBlocks,
  getHarnessConversationSnapshot,
} from '../../../../platform/tauri/harness/snapshots.js';
import { getHarnessItemArtifacts, readHarnessArtifactRange } from '../../../../platform/tauri/harness/artifacts.js';
import { getHarnessInventory } from '../../../../platform/tauri/harness/catalog.js';
import { getTranscriptIntegrity } from '../../../../platform/tauri/harness/integrity.js';
import { onHarnessPersistenceFailure, onHarnessStorageHealth } from '../../../../platform/tauri/harness/events.js';
import { loadTasks } from '../../../../platform/tauri/harness/tasks.js';

test('typed harness platform clients preserve every extracted entity DTO', () => {
  expectTypeOf<Awaited<ReturnType<typeof getHarnessConversationSnapshot>>>().toEqualTypeOf<HarnessConversationSnapshot>();
  expectTypeOf<HarnessConversationSnapshot['binding']>().toEqualTypeOf<HarnessConversationBinding>();
  expectTypeOf<HarnessConversationSnapshot['items'][number]>().toEqualTypeOf<HarnessLedgerItem>();
  expectTypeOf<HarnessConversationSnapshot['turns'][number]>().toEqualTypeOf<HarnessLedgerTurn>();
  expectTypeOf<NonNullable<HarnessConversationSnapshot['tasks']>[number]>().toEqualTypeOf<HarnessSubagentTask>();
  expectTypeOf<Awaited<ReturnType<typeof getHarnessItemContentBlocks>>>().toEqualTypeOf<HarnessContentBlockPage>();
  expectTypeOf<HarnessContentBlockPage['blocks'][number]>().toEqualTypeOf<HarnessContentBlock>();
  expectTypeOf<HarnessContentBlock['storage']>().toEqualTypeOf<HarnessContentBlockStorage>();
  expectTypeOf<Extract<HarnessContentBlockStorage, { kind: 'reference' }>['target']>().toEqualTypeOf<SafeContentTarget>();
  expectTypeOf<Awaited<ReturnType<typeof listHarnessConversationPage>>>().toEqualTypeOf<ConversationListPage>();
  expectTypeOf<Awaited<ReturnType<typeof listCurrentHarnessConversations>>[number]>().toEqualTypeOf<ConversationListItem>();
  expectTypeOf<ConversationListItem['activity']>().toEqualTypeOf<ConversationListActivity>();
  expectTypeOf<Awaited<ReturnType<typeof openHarnessConversation>>>().toEqualTypeOf<HarnessConversationSnapshot>();
  expectTypeOf<Awaited<ReturnType<typeof loadTasks>>>().toEqualTypeOf<TaskPage>();
  expectTypeOf<TaskPage['tasks'][number]>().toEqualTypeOf<TaskSummary>();
  expectTypeOf<TaskSummary['state']>().toEqualTypeOf<TaskState>();
  expectTypeOf<Awaited<ReturnType<typeof readHarnessArtifactRange>>>().toEqualTypeOf<HarnessArtifactRange>();
  expectTypeOf<Awaited<ReturnType<typeof getHarnessItemArtifacts>>[number]>().toEqualTypeOf<ItemArtifactSummary>();
  expectTypeOf<Awaited<ReturnType<typeof getHarnessInventory>>>().toEqualTypeOf<HarnessInventory>();
  expectTypeOf<Awaited<ReturnType<typeof getTranscriptIntegrity>>>().toEqualTypeOf<TranscriptIntegrityReport>();
  expectTypeOf<Parameters<Parameters<typeof onHarnessPersistenceFailure>[0]>[0]>().toEqualTypeOf<HarnessPersistenceFailure>();
  expectTypeOf<Parameters<Parameters<typeof onHarnessStorageHealth>[0]>[0]>().toEqualTypeOf<HarnessStorageHealthState>();
  expect(CONVERSATION_PAGE_SIZE).toBe(50);
  expect(TASK_PAGE_SIZE).toBe(50);
});

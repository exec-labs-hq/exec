import * as Y from 'yjs';
import type { Editor } from '@exec-studio/core/editor';
import type { ProjectBinding, ProjectDoc } from '@exec-studio/sync';

const AUTHORITATIVE = Symbol('authoritative Canvas update');

interface Replica {
  project: ProjectDoc;
  editor: Editor;
  binding: ProjectBinding;
  settleInput: () => void;
}

/** The caller has already checked its project/account epoch and remote owner. */
export function applyAuthoritativeUpdate(replica: Replica, update: Uint8Array): void {
  replica.editor.cancelNodePreviews();
  replica.settleInput();
  // Pending graph events serialize complete nodes. Finish their local fields
  // before importing remote fields; flush alone never admits an outbound action.
  replica.binding.flush();
  Y.applyUpdate(replica.project.doc, update, AUTHORITATIVE);
}

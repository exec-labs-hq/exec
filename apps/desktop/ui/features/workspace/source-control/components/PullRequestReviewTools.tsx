import { Selector } from '@astryxdesign/core/Selector';
import { Eye, EyeOff, SmilePlus, UserMinus, UserPlus } from 'lucide-react';
import { useState } from 'react';
import type { PullRequestExtraAction } from '../../../../platform/tauri/git/pull-request-extras.js';
import type { PullRequest } from '../../../../platform/tauri/git/pull-request-types.js';
import { PanelDisclosure } from './PanelDisclosure.js';
import type { PrExtraToolId } from './PullRequestExtras.js';
import { usePullRequestProvider } from './PullRequestProvider.js';
import { Action, compactInputClass } from './SourceControlControls.js';

export interface PullRequestReviewToolsState {
  run: (action: PullRequestExtraAction) => Promise<boolean>;
}

export function PullRequestReviewTools({
  pr,
  state,
  disabled: busy,
  openTool,
  onToggleTool,
}: {
  pr: PullRequest;
  state: PullRequestReviewToolsState;
  disabled: boolean;
  openTool?: PrExtraToolId | null;
  onToggleTool?: (id: PrExtraToolId) => void;
}): React.JSX.Element {
  const { capabilities } = usePullRequestProvider();
  const [reviewer, setReviewer] = useState('');
  const [file, setFile] = useState('');
  const [comment, setComment] = useState('');
  const [reaction, setReaction] = useState('+1');
  const comments = [
    ...pr.comments.filter((item) => item.databaseId).map((item) => ({ ...item, target: 'issueComment' as const })),
    ...pr.threads
      .flatMap((thread) => thread.comments)
      .filter((item) => item.databaseId)
      .map((item) => ({ ...item, target: 'reviewComment' as const })),
  ];
  const selectedComment = comments.find((item) => `${item.target}:${item.databaseId}` === comment);

  const reviewerAction = async (remove: boolean): Promise<void> => {
    const name = reviewer.trim();
    if (
      await state.run({
        kind: 'reviewers',
        number: pr.number,
        add: remove ? [] : [name],
        remove: remove ? [name] : [],
      })
    ) {
      setReviewer('');
    }
  };

  return (
    <>
      {pr.state === 'OPEN' && capabilities.reviewers !== false && (
        <PanelDisclosure
          title="Reviewers"
          nested
          open={openTool ? openTool === 'reviewers' : undefined}
          onToggle={onToggleTool ? () => onToggleTool('reviewers') : undefined}
        >
          <div className="flex flex-col gap-1.5">
            <input
              type="text"
              aria-label="Reviewer username"
              placeholder="Reviewer username..."
              value={reviewer}
              disabled={busy}
              onChange={(event) => setReviewer(event.target.value.slice(0, 39))}
              className={compactInputClass}
            />
            <div className="grid grid-cols-2 gap-1.5">
              <Action
                icon={UserMinus}
                fullWidth
                disabled={busy || !reviewer.trim()}
                onClick={() => void reviewerAction(true)}
              >
                Remove
              </Action>
              <Action
                variant="primary"
                icon={UserPlus}
                fullWidth
                disabled={busy || !reviewer.trim()}
                onClick={() => void reviewerAction(false)}
              >
                Request
              </Action>
            </div>
          </div>
        </PanelDisclosure>
      )}
      {comments.length > 0 && capabilities.reactions !== false && (
        <PanelDisclosure
          title="Comment reactions"
          nested
          open={openTool ? openTool === 'reactions' : undefined}
          onToggle={onToggleTool ? () => onToggleTool('reactions') : undefined}
        >
          <div className="flex flex-col gap-1.5">
            <div className="w-full *:w-full">
              <Selector
                label="React to a comment"
                aria-label="React to a comment"
                isLabelHidden
                placeholder="Choose a comment"
                value={comment}
                onChange={setComment}
                isDisabled={busy}
                hasSearch
                options={comments.map((item) => ({
                  value: `${item.target}:${item.databaseId}`,
                  label: `${item.author}: ${item.body.slice(0, 65)}`,
                }))}
                size="sm"
              />
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <div className="w-full *:w-full">
                <Selector
                  label="Reaction"
                  aria-label="Reaction"
                  isLabelHidden
                  value={reaction}
                  onChange={setReaction}
                  isDisabled={busy}
                  variant="input"
                  size="sm"
                  options={[
                    { value: '+1', label: '👍 Like' },
                    { value: '-1', label: '👎 Dislike' },
                    { value: 'heart', label: '❤️ Heart' },
                    { value: 'hooray', label: '🎉 Celebrate' },
                    { value: 'rocket', label: '🚀 Rocket' },
                    { value: 'eyes', label: '👀 Looking' },
                    { value: 'laugh', label: '😄 Laugh' },
                    { value: 'confused', label: '😕 Confused' },
                  ]}
                />
              </div>
              <Action
                icon={SmilePlus}
                fullWidth
                disabled={busy || !selectedComment}
                onClick={() => {
                  if (selectedComment?.databaseId) {
                    void state.run({
                      kind: 'reaction',
                      number: pr.number,
                      commentId: selectedComment.databaseId,
                      target: selectedComment.target,
                      reaction,
                    });
                  }
                }}
              >
                React
              </Action>
            </div>
          </div>
        </PanelDisclosure>
      )}
      {pr.files.length > 0 && capabilities.fileViewed !== false && (
        <PanelDisclosure
          title="Review progress"
          nested
          open={openTool ? openTool === 'progress' : undefined}
          onToggle={onToggleTool ? () => onToggleTool('progress') : undefined}
        >
          <div className="flex flex-col gap-1.5">
            <div className="w-full *:w-full">
              <Selector
                label="Review progress"
                aria-label="Review progress"
                isLabelHidden
                placeholder="Choose a file"
                value={file}
                onChange={setFile}
                isDisabled={busy}
                hasSearch
                options={pr.files.map((item) => ({
                  value: item.path,
                  label: item.path,
                  description: item.viewerViewedState === 'VIEWED' ? 'Viewed' : 'Not viewed',
                }))}
                size="sm"
              />
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <Action
                icon={EyeOff}
                fullWidth
                disabled={busy || !file}
                onClick={() => void state.run({ kind: 'fileViewed', number: pr.number, path: file, viewed: false })}
              >
                Unviewed
              </Action>
              <Action
                icon={Eye}
                fullWidth
                disabled={busy || !file}
                onClick={() => void state.run({ kind: 'fileViewed', number: pr.number, path: file, viewed: true })}
              >
                Viewed
              </Action>
            </div>
          </div>
        </PanelDisclosure>
      )}
    </>
  );
}

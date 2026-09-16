import { useEffect, useState } from 'react';
import { Markdown } from '@astryxdesign/core/Markdown';

import { Modal } from '../../../components/Modal.js';
import { loopRunReport } from '../api.js';
import type { LoopRun, ReportRead } from '../model/contracts.js';

export function ReportDialog({ run, onClose }: { run: LoopRun; onClose: () => void }): React.JSX.Element {
  const [read, setRead] = useState<ReportRead | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void loopRunReport(run.projectId, run.loopId, run.id)
      .then((result) => {
        if (live) setRead(result);
      })
      .catch((error: unknown) => {
        if (live) setFailure(errorText(error));
      });
    return () => {
      live = false;
    };
  }, [run.projectId, run.loopId, run.id]);

  return (
    <Modal open title={`${run.name} report`} onClose={onClose} width={680}>
      <div className="max-h-[60vh] overflow-auto text-[12.5px]">
        {failure ? (
          <p className="text-muted-foreground">{failure}</p>
        ) : read === null ? (
          <p className="text-muted-foreground">Loading…</p>
        ) : read.state === 'available' ? (
          <>
            <Markdown>{read.body}</Markdown>
            <p className="mt-4 text-[11.5px] text-muted-foreground">
              {read.source === 'project'
                ? 'In this Project at .exec/loops, so everybody who pulls it can read it.'
                : 'On this computer only, on this Run’s own branch at .exec/loops. Merge that branch to share it with your team.'}
            </p>
          </>
        ) : read.state === 'too-large' ? (
          <div>
            <p className="text-foreground">This report is too large to show.</p>
            <p className="mt-1 text-[11.5px] text-muted-foreground">
              Something replaced the file at .exec/loops with one much larger than a report. Open it in the workspace to see what is there.
            </p>
          </div>
        ) : read.state === 'not-pulled' ? (
          <div>
            <p className="text-foreground">This report is not on this computer yet.</p>
            <p className="mt-1 text-[11.5px] text-muted-foreground">
              It was written on the computer that ran it and lives in this Project under .exec/loops. Pull the latest main branch, then open it again.
            </p>
          </div>
        ) : (
          <p className="text-muted-foreground">This Run did not get far enough to write a report.</p>
        )}
      </div>
    </Modal>
  );
}

function errorText(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string' && message) return message;
  }
  return 'That could not be completed. Try again.';
}

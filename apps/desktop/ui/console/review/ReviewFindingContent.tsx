/** Plain-text content shared by a review finding in the sidebar and editor. */
import { useState } from 'react';

import { Icon } from '@astryxdesign/core/Icon';

import { ChevronDownGlyph, ChevronRightGlyph } from '../../shared/icons.js';
import { ReviewBody } from './ReviewBody.js';
import { severityLabel, severityTone } from './ReviewProgress.js';
import type { WorkspaceReviewFindingGroup } from './workspace-review-finding-groups.js';

function titleRepeatsBody(title: string, body: string): boolean {
  const normalise = (value: string): string => value.trim().replace(/\s+/g, ' ').toLowerCase();
  const normalizedTitle = normalise(title);
  return normalizedTitle.length > 0 && normalise(body).startsWith(normalizedTitle);
}

function reviewerName(harnessId: string, modelId: string, labelFor?: (harnessId: string) => string): string {
  return [labelFor?.(harnessId) ?? harnessId, modelId].filter(Boolean).join(' · ');
}

/**
 * The complete, attributed evidence for one displayed finding.
 *
 * A consensus finding does not create a synthetic explanation. It keeps each
 * report's title and body on the same card, so agreement is visible without
 * making a person open a second report or wonder which details were omitted.
 */
export function ReviewFindingContent({
  group,
  labelFor,
}: {
  group: WorkspaceReviewFindingGroup;
  labelFor?: (harnessId: string) => string;
}): React.JSX.Element {
  const [expanded, setExpanded] = useState(true);
  const isConsensus = group.reports.length > 1;
  const tone = severityTone(group.severity);
  const detailId = `workspace-review-detail-${group.representative.id}`;

  return (
    <>
      <div className="flex min-w-0 items-center gap-2">
        <span aria-hidden="true" className={`h-3 w-0.5 shrink-0 rounded-pill bg-current ${tone}`} />
        <span className={`shrink-0 type-micro font-medium ${tone}`}>{severityLabel(group.severity)}</span>
        {isConsensus && (
          <span className="min-w-0 flex-1 truncate type-micro text-muted-foreground">
            Found by {group.reports.length} reviewers
          </span>
        )}
        <button
          type="button"
          aria-controls={detailId}
          aria-expanded={expanded}
          onClick={() => setExpanded((current) => !current)}
          className="ml-auto inline-flex h-6 shrink-0 items-center gap-1 rounded-sm px-1.5 type-micro font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
        >
          {expanded ? 'Show less' : 'Show details'}
          <Icon
            icon={expanded ? ChevronDownGlyph : ChevronRightGlyph}
            size="xsm"
            color="inherit"
          />
        </button>
      </div>

      <div id={detailId} className="mt-2 min-w-0">
        {expanded ? (
          group.reports.map((report, index) => {
            const showTitle = !titleRepeatsBody(report.title, report.body);
            return (
              <section
                key={report.id}
                aria-label={isConsensus ? `Report from ${reviewerName(report.harnessId, report.modelId, labelFor)}` : undefined}
                className={index > 0 ? 'mt-3 border-t border-border pt-3' : ''}
              >
                {isConsensus && (
                  <p className="type-caption font-medium text-foreground">
                    {reviewerName(report.harnessId, report.modelId, labelFor)}
                  </p>
                )}
                {showTitle && (
                  <h2 className={(isConsensus ? 'mt-1 ' : '') + 'break-words type-prompt font-medium text-foreground'}>
                    {report.title}
                  </h2>
                )}
                <div className={showTitle ? 'mt-1.5' : isConsensus ? 'mt-1' : ''}>
                  <ReviewBody body={report.body} />
                </div>
              </section>
            );
          })
        ) : (
          <h2 className="break-words type-prompt font-medium text-foreground">
            {group.representative.title}
          </h2>
        )}
      </div>
    </>
  );
}

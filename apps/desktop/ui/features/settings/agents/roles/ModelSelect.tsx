import { useEffect, useState } from 'react';

import { orchestrationKnownModels } from '../../../orchestration/public.js';

/** The known model picker for one managed worker candidate. */
export function ModelSelect({
  harnessId,
  value,
  index,
  onChange,
}: {
  harnessId: string;
  value: string | null;
  index: number;
  onChange: (modelId: string | null) => void;
}): React.JSX.Element {
  const [models, setModels] = useState<Array<{ modelId: string; displayName: string }>>([]);
  useEffect(() => {
    let live = true;
    orchestrationKnownModels(harnessId)
      .then((next) => {
        if (live) setModels(next);
      })
      .catch(() => {
        if (live) setModels([]);
      });
    return () => {
      live = false;
    };
  }, [harnessId]);
  const hasValue = value != null && value.length > 0;
  const known = hasValue && models.some((model) => model.modelId === value);
  return (
    <select
      aria-label={`Model for agent ${index + 1}`}
      value={value ?? ''}
      onChange={(event) => onChange(event.target.value || null)}
      className="h-7 w-40 shrink-0 rounded-sm border border-border bg-card px-2 type-caption text-foreground outline-none focus:border-border-strong"
    >
      <option value="">Default model</option>
      {models.map((model) => (
        <option key={model.modelId} value={model.modelId}>{model.displayName}</option>
      ))}
      {hasValue && !known && <option value={value}>{value}</option>}
    </select>
  );
}

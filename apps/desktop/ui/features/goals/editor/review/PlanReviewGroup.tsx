import { Button } from '@astryxdesign/core/Button';

/** Plan review starts the same fresh agent flow as workspace review. */
export function PlanReviewGroup({ onReview }: { onReview: () => void }): React.JSX.Element {
  return (
    <Button label="Review plan" size="sm" variant="secondary" className="w-full" onClick={onReview} />
  );
}

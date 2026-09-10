/**
 * Starting a Loop from a sentence.
 *
 * The dialog is deliberately small and deliberately honest. It reads the
 * cadence out of what a person wrote, shows exactly what it understood, and
 * then hands them the ordinary form with those fields filled in. It does not
 * call a model and it never rewrites the objective: the words a person typed
 * are the words the Loop keeps.
 */
import { useMemo, useState } from "react";
import { Button } from "@astryxdesign/core/Button";
import { Icon } from "@astryxdesign/core/Icon";
import { TextArea } from "@astryxdesign/core/TextArea";
import { ChevronRightGlyph, DescribeGlyph } from "../../shared/icons.js";
import { Modal } from "../modals/Modal.js";
import { describeLoop } from "./describe-loop.js";

const EXAMPLES = [
  "Every morning, check the dependencies for new releases and flag breaking changes",
  "Every Monday at 9am, collect every TODO in the codebase and say how old each one is",
  "Find the tests that fail only sometimes",
];

export function DescribeLoopDialog({
  open,
  onClose,
  onContinue,
}: {
  open: boolean;
  onClose: () => void;
  /** Hands the sentence to the form, which fills itself in from it. */
  onContinue: (sentence: string) => void;
}): React.JSX.Element {
  const [sentence, setSentence] = useState("");
  const reading = useMemo(() => describeLoop(sentence), [sentence]);
  const ready = sentence.trim().length > 3;

  const submit = (): void => {
    if (!ready) return;
    onContinue(sentence.trim());
    setSentence("");
  };

  return (
    <Modal
      open={open}
      title="Describe this Loop"
      subtitle="Say what it should do. You can change everything on the next screen."
      width={520}
      onClose={() => {
        setSentence("");
        onClose();
      }}
      onSubmit={submit}
      footer={
        <div className="flex items-center justify-end gap-2">
          <Button
            label="Cancel"
            variant="secondary"
            size="sm"
            onClick={() => {
              setSentence("");
              onClose();
            }}
          />
          <Button
            label="Continue"
            variant="primary"
            size="sm"
            isDisabled={!ready}
            onClick={submit}
          />
        </div>
      }
    >
      <TextArea
        label="What should this Loop do?"
        isLabelHidden
        rows={4}
        placeholder="Every morning, check the dependencies for new releases and flag breaking changes"
        value={sentence}
        onChange={setSentence}
      />

      {/* What was understood, before anything is committed to. A parser that
          worked silently would be a parser nobody could correct. */}
      {ready && (
        <div className="mt-2.5 rounded-card border border-border bg-card/40 px-3 py-2.5">
          <p className="text-[11.5px] text-muted-foreground">From your sentence</p>
          <ul className="mt-1.5 space-y-1 text-[12.5px] text-foreground">
            <li>
              Trigger: {reading.type === "scheduled" ? "Schedule" : "Goal, runs on request"}
            </li>
            {reading.found.map((line) => (
              <li key={line}>{line}</li>
            ))}
            {reading.name && <li>Name: {reading.name}</li>}
          </ul>
          <p className="mt-2 text-[11.5px] text-muted-foreground">
            Everything here is editable on the next screen.
          </p>
        </div>
      )}

      {!ready && (
        <section className="mt-3 overflow-hidden rounded-card border border-border bg-card/60 shadow-inset-hairline">
          <div className="border-b border-border px-3 py-2.5">
            <p className="text-[12px] font-medium text-foreground">Try an example</p>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              Choose one to fill the description.
            </p>
          </div>
          <ul className="divide-y divide-border">
            {EXAMPLES.map((example) => (
              <li key={example}>
                <button
                  type="button"
                  className="group flex w-full items-center gap-2.5 px-3 py-2.5 text-left outline-none transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:bg-muted"
                  onClick={() => setSentence(example)}
                >
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-sm bg-muted text-muted-foreground transition-colors duration-(--duration-fast) group-hover:bg-accent group-hover:text-primary">
                    <Icon icon={DescribeGlyph} size="xsm" color="inherit" />
                  </span>
                  <span className="min-w-0 flex-1 text-[11.5px] leading-[17px] text-muted-foreground transition-colors duration-(--duration-fast) group-hover:text-foreground">
                    {example}
                  </span>
                  <span className="flex shrink-0 text-muted-foreground transition-[color,transform] duration-(--duration-fast) group-hover:translate-x-0.5 group-hover:text-foreground">
                    <Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </Modal>
  );
}

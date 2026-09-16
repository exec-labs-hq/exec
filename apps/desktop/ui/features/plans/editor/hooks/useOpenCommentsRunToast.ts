/** Final Plan editor open-comments run notice. */
import { createElement, useCallback } from "react";
import { Icon } from "@astryxdesign/core/Icon";
import { useToast } from "@astryxdesign/core/Toast";

/** Announces the one local condition that prevents a plan from starting. */
export function useOpenCommentsRunToast(planId: string, openCommentCount: number): () => void {
  const toast = useToast();
  return useCallback(() => {
    if (openCommentCount === 0) return;
    const noun = openCommentCount === 1 ? "comment" : "comments";
    toast({
      body: createElement(
        "span",
        { className: "plan-run-blocked-toast" },
        createElement(Icon, { icon: "info", size: "sm", color: "inherit" }),
        createElement("span", undefined, `Resolve ${openCommentCount} open ${noun} before running this plan.`),
      ),
      type: "info",
      uniqueID: `plan:${planId}:open-comments`,
    });
  }, [openCommentCount, planId, toast]);
}

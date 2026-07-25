import assert from "node:assert/strict";
import test from "node:test";
import { createCadenceFixtures } from "./cadence-fixtures.ts";
import { cadenceReducer, mergeBlocker } from "./cadence-reducer.ts";

test("reviewer comments but cannot invoke an owner revision", () => {
  let state = createCadenceFixtures();
  state = cadenceReducer(state, { type: "SET_PERSONA", persona: "reviewer" });
  const before = state;
  state = cadenceReducer(state, {
    type: "OWNER_REQUEST_REVISION",
    taskId: "task-resumable",
  });
  assert.equal(state, before);
  state = cadenceReducer(state, {
    type: "REVIEWER_ADD_COMMENT",
    taskId: "task-resumable",
    sectionId: "design",
    body: "Clarify rollback.",
    selectedText: "migration",
  });
  assert.equal(state.tasks[0]?.comments.length, 3);
});

test("owner revision stales approval and requires explicit re-request", () => {
  let state = createCadenceFixtures();
  state = cadenceReducer(state, {
    type: "OWNER_TOGGLE_COMMENT",
    taskId: "task-resumable",
    commentId: "c1",
  });
  state = cadenceReducer(state, {
    type: "OWNER_REQUEST_REVISION",
    taskId: "task-resumable",
  });
  assert.ok(state.proposedRevision);
  state = cadenceReducer(state, {
    type: "OWNER_ACCEPT_REVISION",
    taskId: "task-resumable",
  });
  assert.equal(state.tasks[0]?.planVersion, 4);
  assert.equal(state.tasks[0]?.planReviewRequested, false);
  assert.equal(state.tasks[0]?.planApprovedVersion, null);
  state = cadenceReducer(state, {
    type: "OWNER_REREQUEST_PLAN_REVIEW",
    taskId: "task-resumable",
  });
  assert.equal(state.tasks[0]?.planReviewRequested, true);
});

test("merge remains blocked until all gates pass", () => {
  const state = createCadenceFixtures();
  assert.equal(mergeBlocker(state.tasks[0]), "Plan approval is stale");
});

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { Badge } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Divider } from "@astryxdesign/core/Divider";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Heading, Text } from "@astryxdesign/core/Text";
import { HStack, Layout, LayoutContent, LayoutHeader, VStack } from "@astryxdesign/core/Layout";
import { Icon } from "@astryxdesign/core/Icon";
import { MoreMenu } from "@astryxdesign/core/MoreMenu";
import { StatusDot } from "@astryxdesign/core/StatusDot";
import { Toolbar } from "@astryxdesign/core/Toolbar";
import { Tooltip } from "@astryxdesign/core/Tooltip";
import type { Repository } from "../workspace-model.js";
import type { CadenceStatus, CadenceTask } from "./cadence-model.js";
import { useCadence } from "./CadenceProvider.js";
import {
  filteredTasks,
  openComments,
  relativeAge,
  verifiedCount,
} from "./cadence-selectors.js";
import { EmptyCadence, RepositorySelect } from "./cadence-ui.js";

// ============= COLUMN META =============

interface ColumnMeta {
  id: CadenceStatus;
  title: string;
  variant: "neutral" | "accent" | "warning" | "success";
  tooltip: string;
  emptyTitle: string;
  emptyDescription: string;
  emptyIcon: "menu" | "clock" | "wrench" | "checkDouble" | "success";
}

const COLUMNS: ColumnMeta[] = [
  {
    id: "backlog",
    title: "Backlog",
    variant: "neutral",
    tooltip: "Ideas and unstarted work.",
    emptyTitle: "Backlog is empty",
    emptyDescription: "New tasks land here first.",
    emptyIcon: "menu",
  },
  {
    id: "planning",
    title: "Planning",
    variant: "accent",
    tooltip: "Plans being written or reviewed.",
    emptyTitle: "Nothing in planning",
    emptyDescription: "Tasks writing a plan appear here.",
    emptyIcon: "clock",
  },
  {
    id: "in_progress",
    title: "In progress",
    variant: "accent",
    tooltip: "Implementation underway.",
    emptyTitle: "Nothing in progress",
    emptyDescription: "Tasks being built appear here.",
    emptyIcon: "wrench",
  },
  {
    id: "review",
    title: "Review",
    variant: "warning",
    tooltip: "Awaiting review or verification.",
    emptyTitle: "Nothing in review",
    emptyDescription: "Tasks awaiting review appear here.",
    emptyIcon: "checkDouble",
  },
  {
    id: "done",
    title: "Done",
    variant: "success",
    tooltip: "Merged and complete.",
    emptyTitle: "Nothing done yet",
    emptyDescription: "Merged tasks appear here.",
    emptyIcon: "success",
  },
];

// Pointer travel (px) before a press is promoted to a drag, so taps and clicks
// on card controls still register as navigation.
const DRAG_THRESHOLD = 5;
const COLUMN_WIDTH = 288;

interface DropTarget {
  column: CadenceStatus;
  beforeTaskId: string | null;
}

interface DragState {
  id: string;
  width: number;
  height: number;
  offsetX: number;
  offsetY: number;
  pointerX: number;
  pointerY: number;
  target: DropTarget | null;
}

// ============= CARD BODY =============

function CardBody({
  task,
  repository,
  onMove,
}: {
  task: CadenceTask;
  repository: Repository | undefined;
  onMove: (id: string, to: CadenceStatus) => void;
}): React.JSX.Element {
  const comments = openComments(task);
  const verified = verifiedCount(task);
  const moveItems = COLUMNS.filter((column) => column.id !== task.status).map(
    (column) => ({
      label: `Move to ${column.title}`,
      onClick: () => onMove(task.id, column.id),
    }),
  );
  return (
    <VStack gap={2}>
      <HStack hAlign="between" vAlign="start">
        <Badge label={repository?.name ?? "Repository"} variant="neutral" />
        <MoreMenu
          label="Task actions"
          size="sm"
          items={[
            { label: "Open task", onClick: () => {} },
            { type: "divider" },
            ...moveItems,
          ]}
        />
      </HStack>
      <VStack gap={1}>
        <Heading level={4}>{task.title}</Heading>
        <Text type="supporting" color="secondary" maxLines={2}>
          {task.summary}
        </Text>
      </VStack>
      <Text type="supporting" color="secondary">
        {comments
          ? `${comments} open comment${comments === 1 ? "" : "s"} · `
          : task.status === "review"
            ? `${verified}/${task.verification.length} verified · `
            : `${task.phase} · `}
        {relativeAge(task.updatedAt)}
      </Text>
    </VStack>
  );
}

// ============= MAIN =============

export function KanbanPage({
  repositories,
  onNavigate,
}: {
  repositories: Repository[];
  onNavigate: (target: string) => void;
}): React.JSX.Element {
  const { state, dispatch } = useCadence();
  const tasks = filteredTasks(state);
  const [drag, setDrag] = useState<DragState | null>(null);

  const columnEls = useRef(new Map<CadenceStatus, HTMLElement>());
  const cardEls = useRef(new Map<string, HTMLElement>());
  const teardownRef = useRef<(() => void) | null>(null);
  const suppressClick = useRef(false);

  const tasksByColumn = useMemo(() => {
    const map = {
      backlog: [],
      planning: [],
      in_progress: [],
      review: [],
      done: [],
    } as Record<CadenceStatus, CadenceTask[]>;
    for (const task of tasks) map[task.status].push(task);
    return map;
  }, [tasks]);

  const repositoryFor = (id: string) => repositories.find((item) => item.id === id);

  const moveTask = (id: string, to: CadenceStatus) =>
    dispatch({
      type: "HARNESS_MOVE_TASK",
      taskId: id,
      toStatus: to,
      beforeTaskId: null,
    });

  const openTask = (id: string) => {
    dispatch({ type: "SELECT_TASK", taskId: id });
    onNavigate(`cadence-task:${id}`);
  };

  // Resolve a pointer position to a column + the task it should land before.
  const computeTarget = (
    px: number,
    py: number,
    draggedId: string,
  ): DropTarget | null => {
    for (const [colId, el] of Array.from(columnEls.current.entries())) {
      const r = el.getBoundingClientRect();
      if (px < r.left || px > r.right || py < r.top || py > r.bottom) continue;
      const ids = tasksByColumn[colId]
        .filter((task) => task.id !== draggedId)
        .map((task) => task.id);
      for (const id of ids) {
        const cardEl = cardEls.current.get(id);
        if (!cardEl) continue;
        const cr = cardEl.getBoundingClientRect();
        if (py < cr.top + cr.height / 2) return { column: colId, beforeTaskId: id };
      }
      return { column: colId, beforeTaskId: null };
    }
    return null;
  };

  const onCardPointerDown = (e: ReactPointerEvent, id: string) => {
    if (e.button !== 0) return;
    suppressClick.current = false;
    if (
      (e.target as HTMLElement).closest(
        'button, [role="menuitem"], [role="menu"]',
      )
    )
      return;
    const el = cardEls.current.get(id);
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    const offsetX = startX - rect.left;
    const offsetY = startY - rect.top;
    const { width, height } = rect;
    let started = false;
    let target: DropTarget | null = null;

    const onMove = (ev: PointerEvent) => {
      if (
        !started &&
        Math.abs(ev.clientX - startX) + Math.abs(ev.clientY - startY) <
          DRAG_THRESHOLD
      )
        return;
      started = true;
      target = computeTarget(ev.clientX, ev.clientY, id);
      setDrag({
        id,
        width,
        height,
        offsetX,
        offsetY,
        pointerX: ev.clientX,
        pointerY: ev.clientY,
        target,
      });
    };
    const onUp = () => {
      teardownRef.current?.();
      if (started) {
        suppressClick.current = true;
        if (target) {
          dispatch({
            type: "HARNESS_MOVE_TASK",
            taskId: id,
            toStatus: target.column,
            beforeTaskId: target.beforeTaskId,
          });
        }
      }
      setDrag(null);
    };
    const teardown = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      teardownRef.current = null;
    };
    teardownRef.current = teardown;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const onCardClick = (e: ReactMouseEvent, id: string) => {
    if (suppressClick.current) {
      suppressClick.current = false;
      return;
    }
    if (
      (e.target as HTMLElement).closest(
        'button, [role="menuitem"], [role="menu"]',
      )
    )
      return;
    openTask(id);
  };

  const draggedTask = drag ? tasks.find((task) => task.id === drag.id) : undefined;
  const isDragging = drag !== null;

  useEffect(() => {
    if (!isDragging) return;
    const previous = document.body.style.userSelect;
    document.body.style.userSelect = "none";
    return () => {
      document.body.style.userSelect = previous;
    };
  }, [isDragging]);
  useEffect(() => () => teardownRef.current?.(), []);

  const renderColumnCards = (colId: CadenceStatus): ReactNode => {
    const colTasks = tasksByColumn[colId];
    const visible = drag
      ? colTasks.filter((task) => task.id !== drag.id)
      : colTasks;
    const ghost = drag && drag.target && drag.target.column === colId ? drag : null;
    if (visible.length === 0 && !ghost) return null;

    const nodes: ReactNode[] = [];
    for (const task of visible) {
      if (ghost && ghost.target?.beforeTaskId === task.id) {
        nodes.push(
          <VStack
            key="ghost"
            style={{
              height: ghost.height,
              borderRadius: "var(--radius-container)",
              backgroundColor: "var(--color-background-muted)",
            }}
          />,
        );
      }
      nodes.push(
        <Card
          key={task.id}
          ref={(el) => {
            if (el) cardEls.current.set(task.id, el);
            else cardEls.current.delete(task.id);
          }}
          padding={3}
          className="cursor-grab touch-none select-none transition-shadow duration-100 hover:[box-shadow:var(--shadow-med)]"
          onPointerDown={(e) => onCardPointerDown(e, task.id)}
          onClick={(e) => onCardClick(e, task.id)}
        >
          <CardBody
            task={task}
            repository={repositoryFor(task.repositoryId)}
            onMove={moveTask}
          />
        </Card>,
      );
    }
    if (ghost && ghost.target && ghost.target.beforeTaskId === null) {
      nodes.push(
        <VStack
          key="ghost"
          style={{
            height: ghost.height,
            borderRadius: "var(--radius-container)",
            backgroundColor: "var(--color-background-muted)",
          }}
        />,
      );
    }
    return <VStack gap={2}>{nodes}</VStack>;
  };

  if (state.tasks.length === 0) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <EmptyCadence kind="kanban" onNew={() => onNavigate("new")} />
      </div>
    );
  }

  return (
    <div className="cadence-kanban relative flex h-full min-h-0 flex-col">
      <Layout
        height="fill"
        header={
          <LayoutHeader hasDivider padding={4}>
            <Toolbar
              label="Board actions"
              gap={2}
              startContent={
                <>
                  <Heading level={3}>Kanban</Heading>
                  <Badge label={tasks.length} variant="neutral" />
                </>
              }
              endContent={
                <HStack gap={2} vAlign="center">
                  <RepositorySelect
                    repositories={repositories}
                    value={state.filters.repositoryId}
                    onChange={(repositoryId) =>
                      dispatch({ type: "SET_FILTERS", filters: { repositoryId } })
                    }
                  />
                  <Divider
                    variant="strong"
                    orientation="vertical"
                    className="my-1 h-auto self-stretch"
                  />
                  <Button
                    label="New task"
                    variant="primary"
                    size="sm"
                    onClick={() => onNavigate("new")}
                  />
                </HStack>
              }
            />
          </LayoutHeader>
        }
        content={
          <LayoutContent padding={0}>
            <HStack gap={3} className="h-full overflow-x-auto overflow-y-hidden p-3">
              {COLUMNS.map((meta) => (
                <Card
                  key={meta.id}
                  variant="muted"
                  padding={0}
                  className="h-full shrink-0"
                  style={{ flexBasis: COLUMN_WIDTH }}
                >
                  <Layout
                    height="fill"
                    header={
                      <LayoutHeader hasDivider padding={3}>
                        <HStack hAlign="between" vAlign="center">
                          <HStack gap={2} vAlign="center">
                            <StatusDot
                              variant={meta.variant}
                              label={`${meta.title} status`}
                            />
                            <Heading level={4}>{meta.title}</Heading>
                            <Tooltip content={meta.tooltip}>
                              <Icon icon="info" size="sm" color="secondary" />
                            </Tooltip>
                          </HStack>
                          <Text
                            type="supporting"
                            color="secondary"
                            hasTabularNumbers
                          >
                            {tasksByColumn[meta.id].length}
                          </Text>
                        </HStack>
                      </LayoutHeader>
                    }
                    content={
                      <LayoutContent
                        ref={(el: HTMLDivElement | null) => {
                          if (el) columnEls.current.set(meta.id, el);
                          else columnEls.current.delete(meta.id);
                        }}
                        padding={2}
                      >
                        {renderColumnCards(meta.id) ?? (
                          <EmptyState
                            isCompact
                            className="py-10"
                            icon={
                              <Icon
                                icon={meta.emptyIcon}
                                size="lg"
                                color="secondary"
                              />
                            }
                            title={meta.emptyTitle}
                            description={meta.emptyDescription}
                          />
                        )}
                      </LayoutContent>
                    }
                  />
                </Card>
              ))}
            </HStack>
          </LayoutContent>
        }
      />
      {drag && draggedTask ? (
        <Card
          padding={3}
          className="pointer-events-none fixed left-0 top-0 z-[1000] cursor-grabbing [box-shadow:var(--shadow-high)]"
          style={{
            width: drag.width,
            transform: `translate(${drag.pointerX - drag.offsetX}px, ${drag.pointerY - drag.offsetY}px)`,
          }}
        >
          <CardBody
            task={draggedTask}
            repository={repositoryFor(draggedTask.repositoryId)}
            onMove={() => {}}
          />
        </Card>
      ) : null}
    </div>
  );
}

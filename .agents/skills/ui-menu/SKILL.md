---
name: ui-menu
description: Action menus and context menus in Exec desktop UI using PopoverMenu, PopoverMenuRow, and MenuDivider. Use for overflow menus, right-click menus, create menus.
---

# Menus

File: `apps/desktop/ui/components/menu/PopoverMenu.tsx`.

```tsx
<PopoverMenu target={target} width={224} ariaLabel="Canvas actions"
  trigger={() => triggerRef.current} onDismiss={() => setTarget(null)}>
  <PopoverMenuRow label="Rename" icon={EditGlyph} onClick={rename} />
  <MenuDivider />
  <PopoverMenuRow label="Delete" icon={ForgetGlyph} destructive onClick={remove} />
</PopoverMenu>
```

- `target` is `{x, y}` or `null` (closed). Open from a click or contextmenu event position.
- Portal to `ownerDocument.body`, `fixed z-[90]`, `quiet-scrollbar`, `rounded-card border border-border-strong bg-floating-panel p-1 shadow-floating`.
- Optional `placement?: 'below' | 'above'` (`data-placement`), auto clamped inside the viewport with an 8px margin, dismisses on outside pointerdown and resize.
- Keyboard: Arrow Up and Down wrap, Home, End, Escape closes and refocuses the trigger. First item (or the checked item) gets focus on open (`menuitem`, `menuitemradio`, and `menuitemcheckbox`).

## Row

`PopoverMenuRow` props: `label`, `icon`, `trailing`, `destructive`, `active`, `checked`, `disabled`, `density` (`regular` h-8, `compact` h-7), `onClick`, `dataClipAction`, submenu props `ariaHasPopup`, `ariaExpanded`, `onMouseEnter`, `onMouseLeave`, `onKeyDown`, `buttonRef`.
When `checked` is boolean, renders `role="menuitemcheckbox"`, `aria-checked={checked}`, and a trailing `CheckGlyph`.
Look: `rounded-sm px-2 type-caption`, icon `xsm` in `text-muted-foreground`, `interactive-surface`, `focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring`, active `bg-muted`, destructive `text-danger`.

## Rules

- Every row has an icon (use glyphs).
- Group with `MenuDivider`. Destructive items go last, after a divider.
- Labels are verbs, sentence case, no trailing ellipsis unless a dialog follows.
- Width is fixed and chosen per menu (about 200-260).
- Submenus use a higher z (`z-[95]`) and `aria-haspopup="menu"`.
- Destination items close the menu after an action; preference toggles (`menuitemcheckbox` or cycling controls) may keep the menu open so the state change stays visible.
- Do not build a second menu implementation. Reuse `PopoverMenu`.

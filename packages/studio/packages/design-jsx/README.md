# @exec-studio/design-jsx

OpenPencil design JSX: build editable scene trees with `<Frame>`, `<Text>`, and the other elements, style them with paint and effect helpers and design variables, and export scene nodes back to JSX.

Set the JSX import source in `tsconfig.json` (`"jsx": "react-jsx"`, `"jsxImportSource": "@exec-studio/design-jsx"`) or per file:

```tsx
/** @jsxImportSource @exec-studio/design-jsx */
import { renderTree } from '@exec-studio/core/design-jsx'
import { Frame, Text, solid } from '@exec-studio/design-jsx'
import { SceneGraph } from '@exec-studio/scene-graph'

const graph = new SceneGraph()
await renderTree(
  graph,
  <Frame w={320} p={16} fill={solid('#FFFFFF')}>
    <Text>Hello</Text>
  </Frame>
)
```

JSX written as a string, as agents and the MCP `render` tool send it, needs no build step:

```ts
import { renderJSX } from '@exec-studio/core/design-jsx'

await renderJSX(graph, '<Frame w={320} p={16} bg="#FFFFFF"><Text>Hello</Text></Frame>')
```

Components that behave as controls are written with Reka UI's element names, in TSX (import `Switch`, `Slider`, `Tabs`, and the other namespaces, typed with their behaviour props) or in strings, and export writes them back the same way:

```tsx
<Switch.Root name="Switch" modelValue="State">
  <Component name="State=Off" w={44} h={24}><Switch.Thumb x={2} y={2} w={20} h={20} /></Component>
  <Component name="State=On" w={44} h={24}><Switch.Thumb x={22} y={2} w={20} h={20} /></Component>
</Switch.Root>
```

This package depends only on `@exec-studio/scene-graph` and `@exec-studio/emit`. Rendering needs icons, SVG conversion, and layout, which `@exec-studio/core/design-jsx` provides; other engines can supply their own through `createDesignJSXRenderer(services)`.

export interface LayerNode {
  id: string
  name: string
  type: string
  layoutMode: string
  /** Whether the layer is a slot frame holding a slot property's content. */
  slot?: boolean
  /** Whether the layer is an icon from a set, which keeps its name to be swapped or exported. */
  icon?: boolean
  visible: boolean
  locked: boolean
  children?: LayerNode[]
}

export interface LayerRow {
  node: LayerNode
  level: number
  hasChildren: boolean
}

export interface LayerSelectionMode {
  additive: boolean
  range: boolean
}


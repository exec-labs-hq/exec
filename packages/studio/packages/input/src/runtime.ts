export interface Cell<T> { value: T }

export function cell<T>(initial: T, changed?: () => void): Cell<T> {
  let value = initial
  return {
    get value() { return value },
    set value(next: T) {
      if (Object.is(value, next)) return
      value = next
      changed?.()
    }
  }
}

export function createListenerScope() {
  const disposers: (() => void)[] = []
  let disposed = false
  function add(dispose: () => void) {
    if (disposed) dispose()
    else disposers.push(dispose)
    return dispose
  }
  function listen<K extends keyof HTMLElementEventMap>(
    target: EventTarget | null,
    type: K,
    callback: (event: HTMLElementEventMap[K]) => void,
    options?: AddEventListenerOptions
  ) {
    if (!target || disposed) return () => {}
    const listener = callback as EventListener
    target.addEventListener(type, listener, options)
    return add(() => target.removeEventListener(type, listener, options))
  }
  return {
    add,
    listen,
    dispose() {
      if (disposed) return
      disposed = true
      for (const dispose of disposers.splice(0).reverse()) dispose()
    }
  }
}

export type ListenerScope = ReturnType<typeof createListenerScope>

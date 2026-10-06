import type { LoopsRootProps } from '../model/loops-root-props.js';
import { LoopsRoot } from './LoopsRoot.js';

export interface LoopsRouteScreenProps extends Omit<LoopsRootProps, 'route'> {
  route: LoopsRootProps['route'] | null;
}

/** Keeps the Loops route mounted only while a Loops URL is active. */
export function LoopsRouteScreen({ route, ...props }: LoopsRouteScreenProps): React.JSX.Element {
  return (
    <section className="relative min-h-0 flex-1 overflow-hidden" hidden={!route}>
      {route ? <LoopsRoot key={props.userId ?? 'preview'} route={route} {...props} /> : null}
    </section>
  );
}

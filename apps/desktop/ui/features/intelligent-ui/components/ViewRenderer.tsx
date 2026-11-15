import { ActionButton } from './ActionButton.js';
import { Chart } from './Chart.js';
import { MAX_LESSON_SCENES } from '../model/catalog.js';
import type { ViewElement } from '../model/resolve.js';
import { DataTable, Progress, Stat } from './data.js';
import { Flow } from './Flow.js';
import { Reveal } from './Reveal.js';
import { Steps } from './Steps.js';
import { Graph } from './Graph.js';
import { Choice, Slider, TextField, Toggle } from './inputs.js';
import { Lesson } from './Lesson.js';
import { Card, Divider, Grid, Row, Stack } from './layout.js';
import { Badge, Caption, Heading, Paragraph } from './typography.js';

function ElementView({ element }: { element: ViewElement }): React.JSX.Element | null {
  const { props } = element;
  const children = <ViewTree elements={element.children} />;
  switch (element.tag) {
    case 'stack': return <Stack props={props}>{children}</Stack>;
    case 'row': return <Row props={props}>{children}</Row>;
    case 'grid': return <Grid props={props}>{children}</Grid>;
    case 'card': return <Card props={props}>{children}</Card>;
    case 'divider': return <Divider />;
    case 'heading': return <Heading props={props} />;
    case 'text': return <Paragraph props={props} />;
    case 'caption': return <Caption props={props} />;
    case 'badge': return <Badge props={props} />;
    case 'stat': return <Stat props={props} />;
    case 'progress': return <Progress props={props} />;
    case 'table': return <DataTable props={props} />;
    case 'chart': return <Chart props={props} />;
    case 'steps': return <Steps props={props} />;
    case 'flow': return <Flow props={props} />;
    case 'graph': return <Graph props={props} />;
    case 'reveal': return <Reveal id={element.key} props={props}>{children}</Reveal>;
    case 'lesson': {
      const scenes = element.children.filter((child) => child.tag === 'scene').slice(0, MAX_LESSON_SCENES);
      return <Lesson id={element.key} props={props} scenes={scenes.map((scene) => ({ element: scene, body: <ViewTree elements={scene.children} /> }))} />;
    }
    case 'scene': return <Stack props={props}>{children}</Stack>;
    case 'slider': return <Slider props={props} />;
    case 'choice': return <Choice props={props} />;
    case 'toggle': return <Toggle props={props} />;
    case 'input': return <TextField props={props} />;
    case 'button': return <ActionButton props={props} />;
  }
}

/** Draws checked elements. The switch is exhaustive over the catalog, so a new tag cannot be forgotten here. */
export function ViewTree({ elements }: { elements: readonly ViewElement[] }): React.JSX.Element {
  return <>{elements.map((element) => <ElementView key={element.key} element={element} />)}</>;
}

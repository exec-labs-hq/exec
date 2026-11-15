import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';

import { Graph } from '../components/Graph.js';

describe('Graph component', () => {
  test('renders card backing rect behind edge labels and enables horizontal scroll for wide diagrams', () => {
    const html = renderToStaticMarkup(
      <Graph
        props={{
          nodes: [
            { id: 'sun', label: 'Sunlight' },
            { id: 'leaf', label: 'Chloroplast' },
            { id: 'sugar', label: 'Glucose' },
            { id: 'cell', label: 'Plant growth' },
          ],
          edges: [
            { from: 'sun', to: 'leaf', label: 'light energy' },
            { from: 'leaf', to: 'sugar', label: 'photosynthesis' },
            { from: 'sugar', to: 'cell', label: 'food and growth' },
          ],
          direction: 'row',
        }}
      />,
    );
    expect(html).toContain('data-edge-label-bg="0"');
    expect(html).toContain('overflow-x-auto');
    expect(html).toContain('min-width:');
  });
});

import { StrictMode } from 'react';

import { mountConsole } from './bootstrap.js';
import { ConsoleEntry } from './entry.js';

mountConsole(
  <StrictMode>
    <ConsoleEntry />
  </StrictMode>,
);

import { StrictMode } from 'react';

import { installGlobalErrorLogging } from '../../platform/logging/index.js';
import { mountConsole } from './bootstrap.js';
import { ConsoleEntry } from './entry.js';

installGlobalErrorLogging('console-window');

mountConsole(
  <StrictMode>
    <ConsoleEntry />
  </StrictMode>,
);

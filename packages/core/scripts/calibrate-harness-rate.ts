import { readFileSync } from 'node:fs';

import {
  calibrateRateTraces,
  parseRateTraceLine,
} from '../src/harness-host/rateCalibration.js';

const paths = process.argv.slice(2);
if (paths.length === 0) {
  process.stderr.write('usage: npm run harness-rate:calibrate -- <trace.ndjson> [...]\n');
  process.exitCode = 2;
} else {
  const traces = paths.map((path) => readFileSync(path, 'utf8')
    .split('\n')
    .filter((line) => line !== '')
    .map(parseRateTraceLine));
  process.stdout.write(`${JSON.stringify(calibrateRateTraces(traces), null, 2)}\n`);
}

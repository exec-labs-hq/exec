#!/usr/bin/env node

import { appendFileSync, statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

const options = parseArguments(process.argv.slice(2));
const databasePath = resolve(options.database);
const outputPath = options.output ? resolve(options.output) : undefined;
const database = new DatabaseSync(databasePath, { readOnly: true });
database.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=5000;');
const startedAt = Date.now();
const deadline = startedAt + options.durationSeconds * 1_000;
const samples = [];

try {
  while (Date.now() <= deadline) {
    const sample = captureSample(database, databasePath, options.pid, startedAt);
    samples.push(sample);
    if (outputPath) appendFileSync(outputPath, `${JSON.stringify(sample)}\n`, { mode: 0o600 });
    if (Date.now() + options.intervalSeconds * 1_000 > deadline) break;
    await delay(options.intervalSeconds * 1_000);
  }
  const report = summarize(samples);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (!report.gates.noStuckIngests || !report.gates.noHiddenRevisionGrowth) {
    process.exitCode = 1;
  }
} finally {
  database.close();
}

function captureSample(database, databasePath, pid, startedAt) {
  const counts = database.prepare(
    `SELECT
       (SELECT COUNT(*) FROM conversation_items WHERE deleted_at IS NULL) AS items,
       (SELECT COUNT(*) FROM conversation_item_identities) AS identities,
       (SELECT COUNT(*) FROM conversation_item_content_blocks) AS blocks,
       (SELECT COUNT(*) FROM artifact_ingests WHERE status IN ('open','finalizing')) AS active_ingests,
       (SELECT COUNT(*) FROM conversation_turns WHERE lifecycle_state IN ('working','finalizing','catching_up')) AS active_turns,
       (SELECT COALESCE(SUM(byte_count),0) FROM artifact_objects WHERE deleted_at IS NULL) AS artifact_bytes`,
  ).get();
  return {
    schemaVersion: 1,
    elapsedSeconds: Math.floor((Date.now() - startedAt) / 1_000),
    items: asNumber(counts.items),
    canonicalIdentities: asNumber(counts.identities),
    contentBlocks: asNumber(counts.blocks),
    activeIngests: asNumber(counts.active_ingests),
    activeTurns: asNumber(counts.active_turns),
    artifactBytes: asNumber(counts.artifact_bytes),
    databaseBytes: fileSize(databasePath),
    walBytes: fileSize(`${databasePath}-wal`),
    ...(pid ? processMetrics(pid) : {}),
  };
}

function summarize(samples) {
  const last = samples.at(-1);
  const latestPlateau = last
    ? samples.filter((sample) => sample.items === last.items && sample.activeTurns === 0)
    : [];
  const firstPlateau = latestPlateau[0];
  return {
    schemaVersion: 1,
    samples: samples.length,
    elapsedSeconds: last?.elapsedSeconds ?? 0,
    final: last ?? null,
    settledPlateau: firstPlateau && last ? {
      samples: latestPlateau.length,
      itemDelta: last.items - firstPlateau.items,
      contentBlockDelta: last.contentBlocks - firstPlateau.contentBlocks,
      activeIngestDelta: last.activeIngests - firstPlateau.activeIngests,
      databaseByteDelta: last.databaseBytes - firstPlateau.databaseBytes,
      walByteDelta: last.walBytes - firstPlateau.walBytes,
      ...(last.rssBytes !== undefined && firstPlateau.rssBytes !== undefined
        ? { rssByteDelta: last.rssBytes - firstPlateau.rssBytes }
        : {}),
      ...(last.fileDescriptors !== undefined && firstPlateau.fileDescriptors !== undefined
        ? { fileDescriptorDelta: last.fileDescriptors - firstPlateau.fileDescriptors }
        : {}),
    } : null,
    gates: {
      noStuckIngests: (last?.activeIngests ?? 0) === 0,
      noHiddenRevisionGrowth: !firstPlateau || !last
        || (last.items === firstPlateau.items && last.contentBlocks === firstPlateau.contentBlocks),
    },
  };
}

function processMetrics(pid) {
  const metrics = {};
  try {
    const rssKiB = Number(execFileSync('/bin/ps', ['-o', 'rss=', '-p', String(pid)], {
      encoding: 'utf8', timeout: 2_000,
    }).trim());
    if (Number.isFinite(rssKiB)) metrics.rssBytes = rssKiB * 1_024;
  } catch {
    // A platform may restrict process inspection while still allowing database checks.
  }
  try {
    const descriptorLines = execFileSync('/usr/sbin/lsof', ['-n', '-p', String(pid)], {
      encoding: 'utf8', timeout: 5_000,
    }).trim().split('\n');
    metrics.fileDescriptors = Math.max(0, descriptorLines.length - 1);
  } catch {
    // File-descriptor inspection is optional and independent from RSS.
  }
  return metrics;
}

function parseArguments(args) {
  const values = new Map();
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index];
    const value = args[index + 1];
    if (!key?.startsWith('--') || !value) throw new Error('arguments must be --name value pairs');
    values.set(key.slice(2), value);
  }
  const database = values.get('database');
  if (!database) throw new Error('required: --database PATH');
  const pid = values.has('pid')
    ? boundedInteger(values.get('pid'), 1, 2_147_483_647)
    : undefined;
  return {
    database,
    output: values.get('output'),
    pid,
    durationSeconds: boundedInteger(values.get('duration-seconds') ?? '10800', 1, 86_400),
    intervalSeconds: boundedInteger(values.get('interval-seconds') ?? '30', 1, 3_600),
  };
}

function boundedInteger(raw, minimum, maximum) {
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error('invalid numeric argument');
  }
  return value;
}

function fileSize(path) {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

function asNumber(value) {
  return typeof value === 'bigint' ? Number(value) : Number(value ?? 0);
}

function delay(milliseconds) {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));
}

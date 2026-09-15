#!/usr/bin/env node

import { statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';

const options = parseArguments(process.argv.slice(2));
const databasePath = resolve(options.database);
const database = new DatabaseSync(databasePath, { readOnly: true });

try {
  database.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=5000;');
  const corpus = database.prepare(
    `SELECT
       (SELECT COUNT(*) FROM conversations WHERE deleted_at IS NULL) AS conversations,
       (SELECT COUNT(*) FROM conversation_items WHERE deleted_at IS NULL) AS items,
       (SELECT COUNT(*) FROM conversation_item_content_blocks) AS blocks,
       (SELECT COUNT(*) FROM artifact_objects WHERE deleted_at IS NULL) AS artifacts`,
  ).get();
  const selected = options.conversation
    ? database.prepare(
      'SELECT id,user_id,(SELECT COUNT(*) FROM conversation_items WHERE conversation_id=conversations.id AND deleted_at IS NULL) AS item_count FROM conversations WHERE id=? AND deleted_at IS NULL',
    ).get(options.conversation)
    : database.prepare(
      'SELECT conversation.id,conversation.user_id,COUNT(item.id) AS item_count FROM conversations AS conversation JOIN conversation_items AS item ON item.conversation_id=conversation.id AND item.deleted_at IS NULL WHERE conversation.deleted_at IS NULL GROUP BY conversation.id ORDER BY item_count DESC LIMIT 1',
    ).get();
  if (!selected) throw new Error('no visible conversation is available to benchmark');

  const page = database.prepare(
    `SELECT id,sequence,source,kind,turn_id,parent_item_id,text_content,payload_json,
            content_sha256,created_at,recovered,post_settlement
     FROM conversation_items
     WHERE conversation_id=? AND user_id=? AND deleted_at IS NULL
     ORDER BY sequence DESC LIMIT ?`,
  );
  const firstRead = measuredPageRead(database, page, selected.id, selected.user_id, options.pageSize);
  const samples = [];
  for (let iteration = 0; iteration < options.iterations; iteration += 1) {
    samples.push(measuredPageRead(
      database,
      page,
      selected.id,
      selected.user_id,
      options.pageSize,
    ));
  }
  samples.sort((left, right) => left - right);
  const report = {
    schemaVersion: 1,
    corpus: {
      databaseBytes: fileSize(databasePath),
      walBytes: fileSize(`${databasePath}-wal`),
      conversations: asNumber(corpus.conversations),
      items: asNumber(corpus.items),
      contentBlocks: asNumber(corpus.blocks),
      artifacts: asNumber(corpus.artifacts),
      selectedConversationItems: asNumber(selected.item_count),
    },
    page: {
      pageSize: options.pageSize,
      iterations: options.iterations,
      firstReadMs: round(firstRead),
      p50Ms: round(percentile(samples, 0.50)),
      p95Ms: round(percentile(samples, 0.95)),
      p99Ms: round(percentile(samples, 0.99)),
    },
    gates: {
      firstReadAtMost750Ms: firstRead <= 750,
      warmP95AtMost150Ms: percentile(samples, 0.95) <= 150,
    },
  };
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (!report.gates.firstReadAtMost750Ms || !report.gates.warmP95AtMost150Ms) {
    process.exitCode = 1;
  }
} finally {
  database.close();
}

function measuredPageRead(database, statement, conversationId, userId, pageSize) {
  const started = performance.now();
  const items = statement.all(conversationId, userId, pageSize);
  if (items.length > 0) {
    const placeholders = items.map(() => '?').join(',');
    database.prepare(
      `SELECT id,conversation_item_id,block_key,ordinal,content_model_version,
              semantic_type,relation,label,media_type,revision,storage_kind,
              inline_text,inline_json,reference_json,artifact_id,metadata_json,
              complete,content_sha256,byte_count
       FROM conversation_item_content_blocks
       WHERE conversation_item_id IN (${placeholders})
       ORDER BY conversation_item_id,ordinal`,
    ).all(...items.map((item) => item.id));
  }
  return performance.now() - started;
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
  return {
    database,
    conversation: values.get('conversation'),
    iterations: boundedInteger(values.get('iterations') ?? '100', 5, 10_000),
    pageSize: boundedInteger(values.get('page-size') ?? '200', 1, 500),
  };
}

function boundedInteger(raw, minimum, maximum) {
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error('invalid numeric argument');
  }
  return value;
}

function percentile(sorted, quantile) {
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * quantile) - 1)] ?? 0;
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

function round(value) {
  return Math.round(value * 1_000) / 1_000;
}

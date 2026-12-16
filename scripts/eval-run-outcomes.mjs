#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { summarizeRunOutcomes } from '../agent/brain/run-outcomes.mjs';

const target = process.argv[2] || '.kiln/brain/runs';
const files = [];
function collect(entry) {
  const stat = fs.statSync(entry);
  if (stat.isDirectory()) {
    for (const name of fs.readdirSync(entry).sort()) {
      const child = path.join(entry, name);
      if (files.length >= 10_000) break;
      collect(child);
    }
  } else if (stat.isFile() && entry.endsWith('.jsonl')) files.push(entry);
}
try {
  collect(target);
  const traces = [];
  let unreadable = 0;
  for (const file of files.slice(0, 10_000)) {
    try {
      const events = fs.readFileSync(file, 'utf8').split('\\n').filter(Boolean).slice(0, 50_000)
        .map((line) => JSON.parse(line));
      traces.push({ events });
    } catch { unreadable += 1; }
  }
  const report = summarizeRunOutcomes(traces);
  report.sourceFiles = files.length;
  report.unreadableFiles = unreadable;
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  console.error('Run outcome evaluation failed: ' + error.message);
  process.exitCode = 2;
}

/**
 * Recompute and write provenance for a paired weights/vector snapshot without
 * re-training or re-embedding it.
 *
 *   node scripts/stamp-provenance.mjs
 *   node scripts/stamp-provenance.mjs --check
 *   node scripts/stamp-provenance.mjs --weights model/weights.js \
 *     --vectors model/memory-vectors.js --corpus model/corpus.json
 *
 * The generators already write provenance, but a manual prefix slice or
 * truncation can leave an artifact with missing or stale snapshot metadata.
 * This script reads the artifact payloads as the source of truth, verifies the
 * docs still match the eligible corpus prefix, verifies the vector groups and
 * dimensions, and rewrites only metadata/count fields. It never embeds, trains,
 * or changes a doc or vector row.
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  DEFAULT_EMBEDDING_MODEL,
  SOURCE_CORPUS,
  corpusPrefixSha256,
  eligibleCorpus,
} from './snapshot-provenance.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const MARKER = 'export default ';

export function parseArtifact(body) {
  const marker = body.indexOf(MARKER);
  if (marker === -1) throw new Error(`artifact is missing "${MARKER.trim()}"`);
  const json = body
    .slice(marker + MARKER.length)
    .trim()
    .replace(/;\s*$/, '');
  try {
    return JSON.parse(json);
  } catch (error) {
    throw new Error(`artifact payload is not valid JSON: ${error.message}`);
  }
}

export function serializeArtifact(originalBody, payload) {
  const marker = originalBody.indexOf(MARKER);
  const prefix = marker === -1 ? '' : originalBody.slice(0, marker);
  return `${prefix}${MARKER}${JSON.stringify(payload)};\n`;
}

function decodedLength(row) {
  if (typeof row?.v !== 'string' || row.v.length === 0) {
    throw new Error('vector row is missing a base64 value');
  }
  const bytes = Buffer.from(row.v, 'base64');
  if (bytes.length === 0) throw new Error('vector row decodes to zero bytes');
  return bytes.length;
}

export function stampArtifacts({ corpus, weights, vectors }) {
  if (!Array.isArray(corpus)) throw new Error('corpus must be an array');
  if (!Array.isArray(weights?.docs) || weights.docs.length === 0) {
    throw new Error('weights artifact has no docs');
  }
  if (!Array.isArray(vectors?.vectors) || vectors.vectors.length === 0) {
    throw new Error('vector artifact has no groups');
  }

  const memories = weights.docs.length;
  if (vectors.vectors.length !== memories) {
    throw new Error(
      `weights has ${memories} docs but vectors has ${vectors.vectors.length} groups; stamp both artifacts from the same slice`,
    );
  }

  const eligible = eligibleCorpus(corpus);
  if (memories > eligible.length) {
    throw new Error(`weights has ${memories} docs but the eligible corpus has only ${eligible.length}`);
  }
  const prefix = eligible.slice(0, memories);
  const mismatch = weights.docs.findIndex(
    (doc, index) => doc?.p !== prefix[index]?.prompt || doc?.a !== prefix[index]?.answer,
  );
  if (mismatch !== -1) {
    throw new Error(
      `weights doc ${mismatch} does not match eligible corpus prefix pair ${mismatch}; ` +
        'stamp only a slice that is actually the corpus prefix',
    );
  }

  const vectorModel =
    (typeof vectors.model === 'string' && vectors.model.trim()) ||
    (typeof weights.snapshot?.embeddingModel === 'string' && weights.snapshot.embeddingModel.trim()) ||
    DEFAULT_EMBEDDING_MODEL;
  const derivedDim = decodedLength(vectors.vectors[0]?.[0]);
  const dim = Number.isInteger(vectors.dim) && vectors.dim > 0 ? vectors.dim : derivedDim;
  let variants = 0;
  for (const [groupIndex, group] of vectors.vectors.entries()) {
    if (!Array.isArray(group) || group.length === 0) {
      throw new Error(`vector group ${groupIndex} is empty or malformed`);
    }
    for (const [rowIndex, row] of group.entries()) {
      const bytes = decodedLength(row);
      if (bytes !== dim) {
        throw new Error(
          `vector group ${groupIndex} row ${rowIndex} decodes to ${bytes} bytes, expected ${dim}`,
        );
      }
      variants += 1;
    }
  }

  const prefixSha256 = corpusPrefixSha256(corpus, memories);
  const weightsSnapshot = {
    ...(weights.snapshot || {}),
    sourceCorpus: SOURCE_CORPUS,
    trainedPairs: memories,
    corpusPrefixPairs: memories,
    corpusPrefixSha256: prefixSha256,
    embeddingModel: vectorModel,
    embeddingDim: dim,
  };
  const vectorsSnapshot = {
    ...(vectors.snapshot || {}),
    sourceCorpus: SOURCE_CORPUS,
    memoryCount: memories,
    corpusPrefixPairs: memories,
    corpusPrefixSha256: prefixSha256,
    embeddingModel: vectorModel,
    embeddingDim: dim,
  };

  return {
    // Spread first so every payload field (docs, rewrites, aliases, cards,
    // vector rows, etc.) is preserved. Only count/snapshot metadata changes.
    weights: { ...weights, pairs: memories, snapshot: weightsSnapshot },
    vectors: {
      ...vectors,
      model: vectorModel,
      dim,
      count: memories,
      variants,
      snapshot: vectorsSnapshot,
    },
    report: {
      memories,
      variants,
      corpusPrefixSha256: prefixSha256,
      embeddingModel: vectorModel,
      embeddingDim: dim,
      sourceCorpus: SOURCE_CORPUS,
    },
  };
}

export function readArtifact(file) {
  return parseArtifact(fs.readFileSync(file, 'utf8'));
}

export function writeArtifact(file, originalBody, payload) {
  const body = serializeArtifact(originalBody, payload);
  const temporary = `${file}.tmp`;
  fs.writeFileSync(temporary, body);
  fs.renameSync(temporary, file);
}

function parseArgs(argv) {
  const options = {
    weights: path.join(ROOT, 'model', 'weights.js'),
    vectors: path.join(ROOT, 'model', 'memory-vectors.js'),
    corpus: path.join(ROOT, 'model', 'corpus.json'),
    check: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--check') options.check = true;
    else if (arg === '--weights') options.weights = path.resolve(argv[++index]);
    else if (arg === '--vectors') options.vectors = path.resolve(argv[++index]);
    else if (arg === '--corpus') options.corpus = path.resolve(argv[++index]);
    else if (arg === '--help' || arg === '-h') {
      console.log(
        'usage: node scripts/stamp-provenance.mjs [--check] ' +
          '[--weights model/weights.js] [--vectors model/memory-vectors.js] [--corpus model/corpus.json]',
      );
      process.exit(0);
    } else throw new Error(`unknown argument: ${arg}`);
  }
  return options;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const corpus = JSON.parse(fs.readFileSync(options.corpus, 'utf8'));
  const weightsBody = fs.readFileSync(options.weights, 'utf8');
  const vectorsBody = fs.readFileSync(options.vectors, 'utf8');
  const weights = parseArtifact(weightsBody);
  const vectors = parseArtifact(vectorsBody);
  const result = stampArtifacts({ corpus, weights, vectors });

  const weightsBodyNext = serializeArtifact(weightsBody, result.weights);
  const vectorsBodyNext = serializeArtifact(vectorsBody, result.vectors);
  const stale = weightsBodyNext !== weightsBody || vectorsBodyNext !== vectorsBody;

  if (options.check) {
    if (stale) {
      console.error(
        `provenance is stale: ${result.report.memories} memories, ` +
          `${result.report.variants} variants, ${result.report.corpusPrefixSha256.slice(0, 12)}…`,
      );
      process.exitCode = 1;
      return;
    }
    console.log(
      `provenance OK: ${result.report.memories} memories, ${result.report.variants} variants, ` +
        `${result.report.embeddingModel}, ${result.report.embeddingDim}d`,
    );
    return;
  }

  if (weightsBodyNext !== weightsBody) writeArtifact(options.weights, weightsBody, result.weights);
  if (vectorsBodyNext !== vectorsBody) writeArtifact(options.vectors, vectorsBody, result.vectors);
  console.log(
    `${stale ? 'stamped' : 'unchanged'}: ${result.report.memories} memories, ` +
      `${result.report.variants} variants, ${result.report.corpusPrefixSha256.slice(0, 12)}…, ` +
      `${result.report.embeddingModel}, ${result.report.embeddingDim}d`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(`stamp failed: ${error.message}`);
    process.exitCode = 1;
  }
}

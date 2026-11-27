/**
 * Small helpers for the local sentence-embedding path.
 *
 * The heavy model runs outside the Worker: memory vectors are precomputed by
 * scripts/embed-memory.mjs, and a question's vector comes from the client's
 * local model. The Worker only unpacks, centers and takes dot products. If
 * either side is missing, the engine stays lexical.
 *
 * The payload is int8, so it is kept as int8. Decoding it into 44,012 separate
 * Float32Arrays cost ~150 MiB of transient allocation in a 128 MB isolate;
 * unpacking straight into one contiguous buffer keeps the whole semantic index
 * at roughly a quarter of the float32 size, and cold decode no longer pays for
 * one array object per memory.
 */

function base64Bytes(value) {
  const decoded = atob(String(value || ''));
  const raw = new Uint8Array(decoded.length);
  for (let index = 0; index < decoded.length; index += 1) raw[index] = decoded.charCodeAt(index);
  return raw;
}

/** Unpacks the base64 rows into one signed-byte buffer, keeping each scale. */
function unpackPayload(payload) {
  if (!payload || !Array.isArray(payload.vectors) || !payload.dim) return null;
  const dim = payload.dim;
  const docs = payload.vectors.length;
  const offsets = new Int32Array(docs + 1);
  let rows = 0;
  for (let index = 0; index < docs; index += 1) {
    offsets[index] = rows;
    rows += Array.isArray(payload.vectors[index]) ? payload.vectors[index].length : 1;
  }
  offsets[docs] = rows;
  if (!rows) return null;

  const data = new Int8Array(rows * dim);
  const scales = new Float32Array(rows);
  const mean = new Float32Array(dim);
  let row = 0;
  for (let index = 0; index < docs; index += 1) {
    const list = Array.isArray(payload.vectors[index]) ? payload.vectors[index] : [payload.vectors[index]];
    for (const item of list) {
      const raw = base64Bytes(item?.v);
      if (raw.length !== dim) return null;
      const scale = Number(item?.s);
      if (!Number.isFinite(scale)) return null;
      const base = row * dim;
      // Stored as the dequantisation factor per unit of q, so a row's value is
      // `q * scales[row]` everywhere else in this file.
      scales[row] = scale / 127;
      const factor = scale / 127;
      for (let k = 0; k < dim; k += 1) {
        const value = (raw[k] << 24) >> 24;
        data[base + k] = value;
        // The corpus mean is accumulated in this same pass; a separate pass
        // over 17M values is pure cost.
        mean[k] += value * factor;
      }
      row += 1;
    }
  }
  for (let k = 0; k < dim; k += 1) mean[k] /= rows;
  return { dim, docs, rows, data, scales, offsets, mean };
}

/**
 * Subtracts the corpus mean direction from every memory, normalises each row,
 * and re-quantises it to int8. Sentence embeddings share a common direction,
 * so centering is what makes a real match stand out from a merely on-topic
 * memory; it has to happen before the rows are packed. The mean is returned
 * because a query needs the same subtraction.
 */
function centerAndQuantise(index, mean) {
  const { dim, rows, data, scales } = index;
  const row = new Float32Array(dim);
  for (let r = 0; r < rows; r += 1) {
    const base = r * dim;
    const scale = scales[r];
    let norm = 0;
    let peak = 0;
    for (let k = 0; k < dim; k += 1) {
      const value = data[base + k] * scale - mean[k];
      row[k] = value;
      norm += value * value;
      const magnitude = value < 0 ? -value : value;
      if (magnitude > peak) peak = magnitude;
    }
    if (!norm || !peak) {
      scales[r] = 0;
      for (let k = 0; k < dim; k += 1) data[base + k] = 0;
      continue;
    }
    // Normalise, then spend the full int8 range on this row's own spread. A
    // fixed 1/127 step would throw away most of the precision: a centered,
    // normalised row peaks well below 1.
    const factor = 127 / peak;
    for (let k = 0; k < dim; k += 1) data[base + k] = Math.round(row[k] * factor);
    scales[r] = peak / Math.sqrt(norm) / 127;
    // `data * scale` above is the stored value; after this rewrite it is the
    // normalised, centered component.
  }
  return { ...index, mean };
}

/**
 * A memory may carry one vector or several (its own phrasing plus rewrites).
 * Either way the engine gets a packed index plus per-row offsets.
 */
export function decodeMemoryVectors(payload) {
  const unpacked = unpackPayload(payload);
  if (!unpacked) return null;
  return centerAndQuantise(unpacked, unpacked.mean);
}

/** Packs float vectors (tests and callers that build them directly). */
export function packMemoryVectors(vectors, dim) {
  const docs = vectors.length;
  const offsets = new Int32Array(docs + 1);
  let rows = 0;
  for (let index = 0; index < docs; index += 1) {
    offsets[index] = rows;
    rows += Array.isArray(vectors[index]) ? vectors[index].length : 1;
  }
  offsets[docs] = rows;
  const data = new Int8Array(rows * dim);
  const scales = new Float32Array(rows);
  const mean = new Float32Array(dim);
  let counted = 0;
  let row = 0;
  for (let index = 0; index < docs; index += 1) {
    const list = Array.isArray(vectors[index]) ? vectors[index] : [vectors[index]];
    for (const vector of list) {
      const base = row * dim;
      let peak = 0;
      for (let k = 0; k < dim; k += 1) {
        const value = Number(vector[k]) || 0;
        mean[k] += value;
        const magnitude = value < 0 ? -value : value;
        if (magnitude > peak) peak = magnitude;
      }
      scales[row] = peak ? peak / 127 : 0;
      const factor = peak ? 127 / peak : 0;
      for (let k = 0; k < dim; k += 1) {
        data[base + k] = Math.round((Number(vector[k]) || 0) * factor);
      }
      counted += 1;
      row += 1;
    }
  }
  if (!counted) return null;
  for (let k = 0; k < dim; k += 1) mean[k] /= counted;
  return centerAndQuantise({ dim, docs, rows, data, scales, offsets }, mean);
}

export function normalizeQuery(value, dim) {
  if (!Array.isArray(value) && !(value instanceof Float32Array)) return null;
  if (value.length !== dim) return null;
  const vector = new Float32Array(dim);
  let norm = 0;
  for (let index = 0; index < dim; index += 1) {
    const number = Number(value[index]);
    if (!Number.isFinite(number)) return null;
    vector[index] = number;
    norm += number * number;
  }
  norm = Math.sqrt(norm);
  if (!norm) return null;
  for (let index = 0; index < dim; index += 1) vector[index] /= norm;
  return vector;
}

/** Closest cosine per document, in one pass over the packed int8 buffer. */
export function closestPerDoc(query, index) {
  const { dim, docs, data, scales, offsets } = index;
  const out = new Float32Array(docs);
  for (let doc = 0; doc < docs; doc += 1) {
    let best = -2;
    const start = offsets[doc];
    const end = offsets[doc + 1];
    for (let row = start; row < end; row += 1) {
      const base = row * dim;
      let sum = 0;
      for (let k = 0; k < dim; k += 1) sum += query[k] * data[base + k];
      sum *= scales[row];
      if (sum > best) best = sum;
    }
    out[doc] = best;
  }
  return out;
}

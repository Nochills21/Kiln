/**
 * Compile the reviewable prompt-based memory-card manifest for a weight set.
 *
 * Cards are retrieval metadata, not trained text. Keeping the manifest separate
 * lets a narrowly-scoped safety correction ship without rebuilding embeddings
 * or changing the corpus snapshot.
 */
const clean = (value) =>
  [...new Set((Array.isArray(value) ? value : []).map((item) => String(item).trim()).filter(Boolean))];

export function applyMemoryCardManifest(weightSet, manifest = []) {
  if (!weightSet || !Array.isArray(weightSet.docs)) return weightSet;
  const positions = new Map(weightSet.docs.map((doc, index) => [doc.p, index]));
  const byIndex = new Map(
    (Array.isArray(weightSet.cards) ? weightSet.cards : [])
      .filter((entry) => Number.isInteger(entry?.i) && weightSet.docs[entry.i])
      .map((entry) => [
        entry.i,
        {
          i: entry.i,
          rareSlots: clean(entry.rareSlots),
          hardNegatives: clean(entry.hardNegatives),
        },
      ]),
  );

  for (const entry of Array.isArray(manifest) ? manifest : manifest?.cards || []) {
    const index = positions.get(entry?.of);
    if (index === undefined) continue;
    const previous = byIndex.get(index) || { i: index, rareSlots: [], hardNegatives: [] };
    const rareSlots = clean([...previous.rareSlots, ...clean(entry.rareSlots)]);
    const hardNegatives = clean([...previous.hardNegatives, ...clean(entry.hardNegatives)]);
    if (rareSlots.length || hardNegatives.length) {
      byIndex.set(index, { i: index, rareSlots, hardNegatives });
    }
  }

  return {
    ...weightSet,
    cards: [...byIndex.values()].sort((left, right) => left.i - right.i),
  };
}

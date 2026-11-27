import { KilnMemory } from './memory.js';
import { createDefaultDeps, processTeacherQueue } from './teacherDistiller.js';

/**
 * Background queue consumer. Run it on a schedule or as a separate worker:
 *   npm run browser:teacher -- --limit 3
 *
 * It exits non-zero when the model or validator is not configured, rather than
 * writing an unverified guess into kiln_memory.
 */

const limitFlag = process.argv.indexOf('--limit');
const limit = limitFlag >= 0 ? Number(process.argv[limitFlag + 1]) || 3 : 3;
const memory = new KilnMemory();

try {
  const deps = createDefaultDeps(memory);
  const summary = await processTeacherQueue({ deps, limit });
  console.log(JSON.stringify({ ...summary, memory: memory.count() }, null, 2));
} catch (error) {
  console.error(
    JSON.stringify(
      {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        hint: 'Configure NEMOTRON_API_KEY/NVIDIA_API_KEY, NEMOTRON_MODEL, a search provider and KILN_VALIDATOR_URL.',
      },
      null,
      2,
    ),
  );
  process.exitCode = 1;
} finally {
  memory.close();
}

// Gate helper: merge/export dry runs must succeed and print their plan schemas.
import { spawnSync } from 'node:child_process';

const run = (args) => {
  const result = spawnSync('python', args, { encoding: 'utf8' });
  if (result.status !== 0) {
    process.stderr.write(result.stderr || result.stdout || 'dry run failed\n');
    process.exit(1);
  }
  return result.stdout;
};

const merge = run([
  '-m',
  'training.adapt.merge_adapter',
  '--adapter',
  'training/adapt/outputs/none',
  '--output',
  'training/adapt/outputs/merged',
  '--dry-run',
]);
if (!merge.includes('kiln.adapt.merge-plan.v1')) {
  console.error('merge dry run did not print its plan');
  process.exit(1);
}
if (!merge.includes('"ready": false')) {
  console.error('merge dry run should report ready false without an adapter');
  process.exit(1);
}
const exported = run([
  '-m',
  'training.adapt.export_gguf',
  '--merged',
  'training/adapt/outputs/none',
  '--output',
  'training/adapt/outputs/gguf',
  '--dry-run',
]);
if (!exported.includes('"Q4_K_M"') || !exported.includes('"Q5_K_M"') || !exported.includes('"Q6_K"')) {
  console.error('export dry run is missing quantisation variants');
  process.exit(1);
}
console.log('merge plan:', 'kiln.adapt.merge-plan.v1', 'export plan:', 'kiln.adapt.export-plan.v1');

// Training uses the desktop app's own page checker. Reads JSON lines
// {"html": "..."} on stdin, writes JSON lines {"issues": [...]} on stdout.
// With --system, prints the build system prompt instead.
const builder = require('../builder.js');

if (process.argv.includes('--system')) {
  process.stdout.write(JSON.stringify({ kiln: builder.KILN_SYSTEM, build: builder.BUILD_SYSTEM }));
} else {
  let input = '';
  process.stdin.on('data', (chunk) => (input += chunk));
  process.stdin.on('end', () => {
    for (const line of input.split('\n')) {
      if (!line.trim()) continue;
      process.stdout.write(`${JSON.stringify({ issues: builder.checkPage(JSON.parse(line).html) })}\n`);
    }
  });
}

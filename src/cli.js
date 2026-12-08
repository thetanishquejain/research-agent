// Run without the browser:  node src/cli.js "your question"  [--deep] [--dry]
import { runResearch } from './agent.js';

const args = process.argv.slice(2);
if (args.includes('--dry')) process.env.DRY_RUN = '1';
const depth = args.includes('--deep') ? 'deep' : 'quick';
const question = args.filter((a) => !a.startsWith('--')).join(' ').trim();

if (!question) {
  console.error('Usage: node src/cli.js "your question" [--deep] [--dry]');
  process.exit(1);
}

try {
  const { files, stats, warnings } = await runResearch({
    question,
    depth,
    emit: (e) => {
      if (e.type === 'step') console.log(e.message);
    },
  });
  console.log('\nStats:', stats);
  if (warnings.length) console.log(`${warnings.length} warning(s) above.`);
  console.log('Files in reports/:', Object.values(files).join(', '));
} catch (err) {
  console.error(`\nFailed: ${err.message}`);
  process.exitCode = 1; // not process.exit(): avoids a Windows libuv assertion with open sockets
}

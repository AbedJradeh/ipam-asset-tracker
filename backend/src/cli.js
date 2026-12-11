// Usage: node src/cli.js migrate | seed [--force] | status | create-admin <username>   (password: ADMIN_PASSWORD env or stdin)
import { createPgDb } from './db/index.js';
import { migrate, seed, pendingMigrations } from './db/migrate.js';
import { createAdmin } from './db/users.js';

const [cmd, ...flags] = process.argv.slice(2);
if (!process.env.DATABASE_URL) { console.error('DATABASE_URL is required'); process.exit(2); }
const db = createPgDb({ connectionString: process.env.DATABASE_URL, max: 1, statementTimeoutMs: 120_000 });
const log = (m) => console.log(`[${cmd}] ${m}`);
async function readStdin() {
  let s = '';
  for await (const chunk of process.stdin) s += chunk;
  return s.replace(/\r?\n$/, '');
}

try {
  if (cmd === 'migrate') {
    const applied = await migrate(db, { log });
    log(applied.length ? `${applied.length} migration(s) applied` : 'schema up to date');
  } else if (cmd === 'seed') {
    await seed(db, { force: flags.includes('--force'), log });
  } else if (cmd === 'status') {
    const pending = await pendingMigrations(db);
    log(pending.length ? `pending: ${pending.join(', ')}` : 'schema up to date');
    process.exitCode = pending.length ? 1 : 0;
  } else if (cmd === 'create-admin') {
    const password = process.env.ADMIN_PASSWORD ?? (process.stdin.isTTY ? '' : await readStdin());
    const { id, created } = await createAdmin(db, { username: flags[0], password });
    log(`${created ? 'created' : 'reset password and admin role for'} user ${flags[0]} (id ${id})`);
  } else {
    console.error('usage: cli.js migrate | seed [--force] | status | create-admin <username>');
    process.exitCode = 2;
  }
} catch (err) {
  console.error(`[${cmd}] failed:`, err.message);
  process.exitCode = 1;
} finally {
  await db.close();
}

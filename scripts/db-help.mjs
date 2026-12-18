/* Prints the database-maintenance cheat sheet. Run with: pnpm db:help
 * Cross-platform (plain Node, no shell builtins). Full runbook: docs/operations/MAINTENANCE.md */

const B = '\x1b[1m';
const C = '\x1b[36m';
const D = '\x1b[2m';
const R = '\x1b[0m';
const tty = process.stdout.isTTY;
const c = (code, s) => (tty ? code + s + R : s);

const lines = [
  '',
  c(B, 'Database maintenance — the only 3 commands'),
  '',
  `  ${c(C, 'pnpm migrate:up')}`,
  `     Apply any new database changes. Run after pulling code that changed the schema.`,
  `     Safe to re-run — does nothing if there is nothing new.`,
  '',
  `  ${c(C, 'pnpm partitions:ensure 3')}`,
  `     Make sure the next 3 months of log partitions exist. (Server job: run monthly.)`,
  '',
  `  ${c(C, 'pnpm outbox:prune 30')}`,
  `     Delete delivered webhook rows older than 30 days. (Server job: run daily.)`,
  `     Needs a number; only removes already-DELIVERED rows.`,
  '',
  c(D, '  Day-to-day on your machine you usually only need:  pnpm migrate:up'),
  c(D, '  On a server these run automatically once scheduled — you never type them.'),
  c(D, '  Full runbook (k8s / docker / cron):  docs/operations/MAINTENANCE.md'),
  '',
];

console.log(lines.join('\n'));

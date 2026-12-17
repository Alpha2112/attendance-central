import { loadDatabaseConfig } from '@attendance/config';
import { createLogger } from '@attendance/logging';
import { DatabaseClient } from './pool.js';
import { DatabaseMigrator } from './migrator.js';
import { ensureAllFuturePartitions, dropOldPartitions, PARTITIONED_TABLES } from './partitions.js';
import { prunePublishedOutbox } from './outbox-maintenance.js';

async function main(): Promise<void> {
  const action = process.argv[2] || 'up';
  const config = loadDatabaseConfig();
  const logger = createLogger({ serviceName: 'database-cli', level: 'info' });
  const client = new DatabaseClient({ config, logger });
  const migrator = new DatabaseMigrator(client, logger);

  try {
    if (action === 'up') {
      logger.info('Starting schema migrations...');
      const result = await migrator.runMigrations();
      logger.info(
        { executed: result.executed, total: result.total },
        `Migration run finished. ${result.executed.length} new migrations executed.`,
      );
    } else if (action === 'seed') {
      logger.info('Seeding database with initial data...');
      await migrator.seed();
      logger.info('Database seed finished successfully.');
    } else if (action === 'status') {
      const executed = await migrator.getExecutedMigrations();
      logger.info({ executed }, `Executed migrations: ${executed.join(', ') || 'None'}`);
    } else if (action === 'partitions:ensure') {
      // Additive, idempotent — schedule this (cron / k8s CronJob) ahead of month end.
      const monthsAhead = Number(process.argv[3] ?? 3) || 3;
      logger.info({ monthsAhead }, 'Ensuring future monthly partitions...');
      const results = await ensureAllFuturePartitions(client, monthsAhead, logger);
      const total = results.reduce((n, r) => n + r.added.length, 0);
      logger.info({ results }, `Partition maintenance finished. ${total} partition(s) added.`);
    } else if (action === 'partitions:drop') {
      // DESTRUCTIVE — drops whole months of data. Requires an explicit retention
      // window in months; nothing is dropped without it.
      const retentionMonths = Number(process.argv[3]);
      if (!Number.isInteger(retentionMonths) || retentionMonths < 1) {
        logger.error(
          "partitions:drop requires a positive integer retention window, e.g. 'partitions:drop 24'.",
        );
        process.exit(1);
      }
      logger.warn({ retentionMonths }, 'DROPPING partitions older than retention (data loss)...');
      for (const table of PARTITIONED_TABLES) {
        await dropOldPartitions(client, table, retentionMonths, logger);
      }
    } else if (action === 'outbox:prune') {
      // DESTRUCTIVE — deletes delivered (PUBLISHED) outbox rows older than the given
      // retention window in days (REL-D). Opt-in only; nothing is pruned without it.
      const retentionDays = Number(process.argv[3]);
      if (!Number.isInteger(retentionDays) || retentionDays < 1) {
        logger.error(
          "outbox:prune requires a positive integer retention window in days, e.g. 'outbox:prune 30'.",
        );
        process.exit(1);
      }
      logger.warn({ retentionDays }, 'Pruning PUBLISHED outbox_events older than retention...');
      const res = await prunePublishedOutbox(client, retentionDays, logger);
      logger.info(res, `Outbox prune finished. Deleted ${res.deleted} row(s).`);
    } else {
      logger.error(
        `Unknown action: ${action}. Use 'up', 'seed', 'status', 'partitions:ensure [monthsAhead]', 'partitions:drop <retentionMonths>', or 'outbox:prune <retentionDays>'.`,
      );
      process.exit(1);
    }
  } catch (error) {
    logger.error({ error }, 'Database migration error');
    process.exit(1);
  } finally {
    await client.close();
  }
}

main();

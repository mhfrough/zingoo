/**
 * Prepares a new, empty database for real use: the starting setup and the root account, no sample data.
 *   npm run db:setup                                  local
 *   DB_SYNC=true node dist/database/setup.js          on a server (also creates the tables)
 *
 * Needs ROOT_EMAIL and ROOT_PASSWORD. Safe to run on every start: a list that already has rows is not touched.
 * Afterwards the seed never loads the sample data into this database (settings.sampleDataOff).
 */
import { NestFactory } from '@nestjs/core';
import { DataSource } from 'typeorm';
import { AppModule } from '../app.module';
import { Setting } from '../setup/setup.entities';
import { SettingsService } from '../setup/setup.service';
import { User } from '../users/user.entity';
import { loadStarterSetup } from './setup-data';

async function run() {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  try {
    const db = app.get(DataSource);

    const added = Object.entries(await loadStarterSetup(db));
    // written straight to the table: SettingsService.update() also starts a background approvals re-check, which would
    // still be running when this script closes the connection
    await app.get(SettingsService).get();
    await db.getRepository(Setting).update({ id: 1 }, { sampleDataOff: true });

    if (added.length) for (const [name, n] of added) console.log(`${String(n).padStart(6)}  ${name}`);
    else console.log('The setup is already there; nothing was changed.');

    // nobody could sign in without it, so a missing root account is a failure and not a warning
    if (!(await db.getRepository(User).countBy({ isRoot: true }))) {
      throw new Error('No root account: set ROOT_EMAIL and ROOT_PASSWORD, then run this again.');
    }
    console.log('Ready. No sample data was loaded.');
  } finally {
    await app.close();
  }
}

run().catch((err) => {
  console.error(err.message ?? err);
  process.exit(1);
});

import { DataSource, EntityManager, EntityTarget } from 'typeorm';
import { Account, Category, ContainerType, Currency } from '../setup/setup.entities';
import {
  CONTAINER_TYPES, COST_CENTERS, CURRENCIES, EXPENSE_CATEGORIES, INCOME_CATEGORIES, STARTER_ACCOUNTS,
} from '../setup/setup.constants';

/**
 * The starting setup every database needs before the first entry: currencies, container types, the chart of accounts,
 * cost centers and the income / expense categories. No business data. (Settings, the first company, the pick-lists and
 * the root account are made by the API itself when it starts.)
 *
 * A table that already has rows is left alone, so this never overwrites an edited list. Returns the rows added per table.
 */
export async function loadStarterSetup(db: DataSource): Promise<Record<string, number>> {
  return db.transaction(async (em) => {
    const added: Record<string, number> = {};
    const fill = async <T extends object>(name: string, entity: EntityTarget<T>, rows: object[]) => {
      if (await isEmpty(em, entity)) added[name] = (await em.getRepository(entity).save(rows as T[])).length;
    };
    await fill('currencies', Currency, CURRENCIES);
    await fill('container types', ContainerType, CONTAINER_TYPES);
    await fill('accounts', Account, STARTER_ACCOUNTS.map(([code, name, type]) => ({ code, name, type, active: true })));
    await fill('categories', Category, [
      ...Object.entries(COST_CENTERS).map(([name, budget]) => ({ kind: 'COST_CENTER', name, budget })),
      ...INCOME_CATEGORIES.map((name) => ({ kind: 'INCOME', name, budget: 0 })),
      ...EXPENSE_CATEGORIES.map((name) => ({ kind: 'EXPENSE', name, budget: 0 })),
    ]);
    return added;
  });
}

async function isEmpty<T extends object>(em: EntityManager, entity: EntityTarget<T>) {
  return (await em.getRepository(entity).count()) === 0;
}

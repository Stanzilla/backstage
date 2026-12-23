/*
 * Copyright 2021 The Backstage Authors
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { TestDatabases, mockServices } from '@backstage/backend-test-utils';
import { Knex } from 'knex';
import { DateTime, Duration } from 'luxon';
import waitForExpect from 'wait-for-expect';
import { migrateBackendTasks } from '../database/migrateBackendTasks';
import { DB_TASKS_TABLE, DbTasksRow } from '../database/tables';
import { PluginTaskSchedulerJanitor } from './PluginTaskSchedulerJanitor';
import { createTestScopedSignal } from './__testUtils__/createTestScopedSignal';

const insertTask = async (knex: Knex, task: DbTasksRow) => {
  return knex<DbTasksRow>(DB_TASKS_TABLE)
    .insert(task)
    .onConflict('id')
    .merge(['settings_json']);
};

const getTask = async (knex: Knex): Promise<DbTasksRow> => {
  return (await knex<DbTasksRow>(DB_TASKS_TABLE))[0];
};

jest.setTimeout(60_000);

const databases = TestDatabases.create({
  ids: [
    /* 'MYSQL_8' not supported yet */
    'POSTGRES_18',
    'POSTGRES_14',
    'SQLITE_3',
    'MYSQL_8',
  ],
});

describe.each(databases.eachSupportedId())(
  'PluginTaskSchedulerJanitor, %p',
  databaseId => {
    const logger = mockServices.logger.mock();
    const testScopedSignal = createTestScopedSignal();

    beforeEach(() => {
      jest.resetAllMocks();
    });

    it('Should update date if current_run_expires_at expires', async () => {
      const knex = await databases.init(databaseId);
      await migrateBackendTasks(knex);

      const dateYesterday = new Date(
        new Date().setDate(new Date().getDate() - 1),
      );

      await insertTask(knex, {
        id: 'task1',
        settings_json: '',
        next_run_start_at: new Date('2023-03-01 00:00:00'),
        current_run_ticket: 'ticket',
        current_run_started_at: dateYesterday,
        current_run_expires_at: dateYesterday,
      });

      const worker = new PluginTaskSchedulerJanitor({
        waitBetweenRuns: Duration.fromObject({ milliseconds: 20 }),
        knex,
        logger,
      });

      worker.start(testScopedSignal());

      await waitForExpect(async () => {
        await expect(getTask(knex)).resolves.toEqual(
          expect.objectContaining({
            id: 'task1',
            current_run_ticket: null,
            current_run_started_at: null,
            current_run_expires_at: null,
            last_run_ended_at: expect.anything(),
            last_run_error_json: expect.stringContaining('Task timed out'),
          }),
        );
      });
    });

    it('does not clear a run that was claimed after the expired one was found', async () => {
      const knex = await databases.init(databaseId);
      await migrateBackendTasks(knex);

      // As strings, since SQLite can't compare its timestamps with a Date
      const sqlTime = (time: DateTime) => time.toSQL({ includeOffset: false })!;
      const dateYesterday = sqlTime(DateTime.utc().minus({ days: 1 }));
      const dateTomorrow = sqlTime(DateTime.utc().plus({ days: 1 }));
      await insertTask(knex, {
        id: 'task1',
        settings_json: '',
        next_run_start_at: dateYesterday,
        current_run_ticket: 'expired',
        current_run_started_at: dateYesterday,
        current_run_expires_at: dateYesterday,
      });

      // Replace the expired run just before the janitor sends its update
      let replaced = false;
      const racingKnex = new Proxy(knex, {
        apply(target, thisArg, args) {
          const builder = Reflect.apply(target, thisArg, args);
          const update = builder.update.bind(builder);
          builder.update = (...updateArgs: unknown[]) => {
            const query = update(...updateArgs);
            const then = query.then.bind(query);
            query.then = (onResolve: any, onReject: any) =>
              knex<DbTasksRow>(DB_TASKS_TABLE)
                .update({
                  current_run_ticket: 'live',
                  current_run_expires_at: dateTomorrow,
                })
                .then(() => {
                  replaced = true;
                  return then(onResolve, onReject);
                }, onReject);
            return query;
          };
          return builder;
        },
      });

      const abortController = new AbortController();
      const janitor = new PluginTaskSchedulerJanitor({
        waitBetweenRuns: Duration.fromObject({ minutes: 1 }),
        knex: racingKnex,
        logger,
      });
      const done = janitor.start(abortController.signal);
      await waitForExpect(() => expect(replaced).toBe(true));
      abortController.abort();
      await done;

      await expect(getTask(knex)).resolves.toEqual(
        expect.objectContaining({ current_run_ticket: 'live' }),
      );
    });
  },
);

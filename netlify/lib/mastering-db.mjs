import postgres from 'postgres';
import {getDb} from './db.mjs';
import {sandboxDatabaseMatches} from './mastering-config.mjs';
let testClient;
export function masteringDb(mode) {
  if (mode === 'live') return getDb();
  if (mode !== 'test') throw new Error('Mastering database mode is not enabled.');
  const connectionString=Netlify.env.get('MASTERING_TEST_DATABASE_URL');
  if (!sandboxDatabaseMatches(connectionString,Netlify.env.get('MASTERING_TEST_DB_HOST'))) {
    throw new Error('Mastering sandbox database is not configured.');
  }
  if (!testClient) testClient=postgres(connectionString,{max:2,idle_timeout:20,connect_timeout:10,prepare:false,ssl:'require'});
  return testClient;
}

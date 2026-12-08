export const DEFAULT_DATABASE_URL = 'postgresql://notify:notify@localhost:55432/notify';

/** The one place the API resolves its connection string. */
export function databaseUrl(): string {
  return process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL;
}

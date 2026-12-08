/**
 * Imports a Laravel export (customers, finished orders, vouchers, wallet balances) into the NestJS database.
 *
 *   pnpm --filter @nakes/api etl:laravel -- --dir ./export                          # dry run, writes nothing
 *   pnpm --filter @nakes/api etl:laravel -- --dir ./export --apply --confirm-host=<database host> [--unverified]
 *
 * The export comes from export-laravel.sh (read-only SELECTs). Read etl/README.md before running it for real.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { runImport, type ImportInput } from './load';

const args = process.argv.slice(2);
const flag = (name: string) => args.find((arg) => arg === `--${name}` || arg.startsWith(`--${name}=`));
const value = (name: string) => flag(name)?.split('=')[1] ?? (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : undefined);

function readLines<T>(directory: string, file: string): T[] {
  const path = join(directory, file);
  if (!existsSync(path)) {
    console.warn(`missing ${file}: treated as empty`);
    return [];
  }
  return readFileSync(path, 'utf8').split(/\r?\n/).filter((line) => line.trim()).map((line, index) => {
    try {
      return JSON.parse(line) as T;
    } catch {
      throw new Error(`${file} line ${index + 1} is not valid JSON`);
    }
  });
}

async function main() {
  const directory = value('dir');
  if (!directory) throw new Error('Pass --dir <folder with the .ndjson files>.');
  const apply = flag('apply') !== undefined;
  const url = process.env.DIRECT_DATABASE_URL || process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL (or DIRECT_DATABASE_URL) is not set.');
  const host = new URL(url).host;
  console.log(`target database host: ${host}`);
  if (apply && value('confirm-host') !== host) throw new Error(`--apply writes to ${host}. Repeat the host as --confirm-host=${host} to confirm it is the intended database.`);

  const input: ImportInput = {
    customers: readLines(directory, 'customers.ndjson'),
    orders: readLines(directory, 'orders.ndjson'),
    orderItems: readLines(directory, 'order_items.ndjson'),
    reviews: readLines(directory, 'reviews.ndjson'),
    vouchers: readLines(directory, 'vouchers.ndjson'),
    balances: readLines(directory, 'wallet_customers.ndjson'),
  };
  const prisma = new PrismaClient({ datasources: { db: { url } }, log: [] });
  try {
    const report = await runImport(prisma, input, { apply, markPhoneVerified: flag('unverified') === undefined });
    const out = join(directory, `report-${apply ? 'apply' : 'dry-run'}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
    writeFileSync(out, JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    console.log(`report written to ${out}`);
    if (!apply) console.log('dry run: nothing was written. Check the numbers, then repeat with --apply --confirm-host=<host>.');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exit(1);
});

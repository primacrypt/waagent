import { migrate } from './migrate';

const url = process.env.DATABASE_OWNER_URL;
if (!url) {
  console.error('DATABASE_OWNER_URL is not set');
  process.exit(1);
}
migrate(url)
  .then((applied) => console.log(applied.length ? `applied: ${applied.join(', ')}` : 'up to date'))
  .catch((e) => {
    console.error(e.message);
    process.exit(1);
  });

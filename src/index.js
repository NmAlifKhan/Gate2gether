import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { buildServer } from './server.js';

const defaultConfig = JSON.parse(
  fs.readFileSync(path.resolve('config/default.json'), 'utf8')
);

const host = process.env.HOST || defaultConfig.server.host;
const port = Number(process.env.PORT || defaultConfig.server.port);

const app = await buildServer();

try {
  await app.listen({ host, port });
  console.log('\n🚀 Gate2gether Gateway running at http://' + host + ':' + port);
} catch (err) {
  app.log.error(err);
  process.exit(1);
}

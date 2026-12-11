import pino from 'pino';
import { loadConfig } from './config.js';
import { createPgDb } from './db/index.js';
import { serve } from './serve.js';

const config = loadConfig();
const logger = pino({ level: config.logLevel });
serve({ db: createPgDb({ connectionString: config.databaseUrl }), config, logger });

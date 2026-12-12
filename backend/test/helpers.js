// Integration harness. Default: in-process PGlite (real Postgres engine, WASM).
// CI: set TEST_DATABASE_URL to run the same suites against a real PostgreSQL server.
import pino from 'pino';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { createPgDb, createPgliteDb } from '../src/db/index.js';
import { migrate, seed } from '../src/db/migrate.js';
import { createApp, openapiSpec } from '../src/app.js';

export const TOKEN = 'test-token-0123456789abcdef';
export const auth = { Authorization: `Bearer ${TOKEN}` };

let schemaSeq = 0;
export async function createTestDb() {
  if (process.env.TEST_DATABASE_URL) {
    // Each setup() gets its own schema, so several setups in one file never wipe each other's data.
    const schema = `t_${process.pid}_${++schemaSeq}`;
    const admin = createPgDb({ connectionString: process.env.TEST_DATABASE_URL, max: 1 });
    await admin.exec(`DROP SCHEMA IF EXISTS ${schema} CASCADE; CREATE SCHEMA ${schema};`);
    await admin.close();
    const db = createPgDb({ connectionString: process.env.TEST_DATABASE_URL, max: 10, searchPath: schema });
    const close = db.close;
    db.close = async () => {
      await db.exec(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => {});
      await close();
    };
    return db;
  }
  return createPgliteDb();
}

export async function setup({ withSeed = true, config: overrides = {} } = {}) {
  const db = await createTestDb();
  await migrate(db);
  if (withSeed) await seed(db);
  const config = { apiToken: TOKEN, authDisabled: false, trustProxy: false, version: 'test', logLevel: 'silent', ...overrides };
  const app = createApp({ db, config, logger: pino({ level: 'silent' }) });
  return { db, app, close: () => db.close() };
}

// ---------- OpenAPI contract validation ----------
const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats.default ? addFormats.default(ajv) : addFormats(ajv);
ajv.addSchema(openapiSpec, 'spec.json');

const ptr = (s) => s.replace(/~/g, '~0').replace(/\//g, '~1');
const resolve = (obj) => {
  while (obj && obj.$ref) {
    obj = obj.$ref.replace(/^#\//, '').split('/').reduce((o, k) => o[k.replace(/~1/g, '/').replace(/~0/g, '~')], openapiSpec);
  }
  return obj;
};

/** Asserts the response status is documented for the operation and the body matches its schema. */
export function assertContract(res, specPath, method) {
  const op = openapiSpec.paths[specPath]?.[method];
  if (!op) throw new Error(`operation ${method.toUpperCase()} ${specPath} is not documented`);
  const response = resolve(op.responses[String(res.status)]);
  if (!response) {
    throw new Error(`status ${res.status} not documented for ${method.toUpperCase()} ${specPath}: ${JSON.stringify(res.body)}`);
  }
  if (response.content?.['text/csv']) {
    if (!/^text\/csv/.test(res.headers['content-type'] ?? '')) throw new Error(`expected text/csv, got ${res.headers['content-type']}`);
    return;
  }
  const media = response.content?.['application/json'];
  if (!media) {
    if (res.text) throw new Error(`expected empty body for ${res.status}`);
    return;
  }
  // Point at the raw (possibly $ref) schema inside the spec document so refs resolve against spec.json.
  const directKey = op.responses[String(res.status)].$ref
    ? `${op.responses[String(res.status)].$ref.replace(/^#/, '')}/content/application~1json/schema`
    : `/paths/${ptr(specPath)}/${method}/responses/${res.status}/content/application~1json/schema`;
  const validate = ajv.getSchema(`spec.json#${directKey}`);
  if (!validate(res.body)) {
    throw new Error(`${method.toUpperCase()} ${specPath} ${res.status} violates spec:\n${ajv.errorsText(validate.errors, { separator: '\n' })}\nbody: ${JSON.stringify(res.body).slice(0, 800)}`);
  }
}

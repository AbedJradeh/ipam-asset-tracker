import { ZodError } from 'zod';

export class HttpError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export const notFound = (what = 'resource') => new HttpError(404, `${what} not found`);

const CONSTRAINT_MESSAGES = {
  users_username_lower_uq: 'username already exists',
  subnets_no_overlap: 'subnet overlaps an existing subnet',
  subnets_gateway_inside: 'gateway must be a host address inside the subnet',
  assets_warranty_after_purchase: 'warranty_until must be on or after purchased_on',
  ip_addresses_address_key: 'address is already allocated',
  sites_code_key: 'site code already exists',
  vlans_site_id_vid_key: 'VLAN ID already exists at this site',
  assets_asset_tag_key: 'asset tag already exists',
  assets_serial_key: 'serial number already exists',
};

/** Maps a thrown error to { status, body }. Never leaks internals for 5xx. */
export function toHttp(err) {
  if (err instanceof HttpError) {
    return { status: err.status, body: { error: err.message, ...(err.details ? { details: err.details } : {}) } };
  }
  if (err instanceof ZodError) {
    return {
      status: 400,
      body: { error: 'validation failed', details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) },
    };
  }
  // body-parser errors (malformed JSON, payload too large) carry a 4xx status.
  if (err && typeof err.status === 'number' && err.status >= 400 && err.status < 500 && err.type) {
    return { status: err.status, body: { error: err.type === 'entity.parse.failed' ? 'malformed JSON body' : err.message } };
  }
  const code = err && err.code;
  const known = err && err.constraint && CONSTRAINT_MESSAGES[err.constraint];
  switch (code) {
    case '23505': return { status: 409, body: { error: known || 'duplicate value', constraint: err.constraint } };
    case '23P01': return { status: 409, body: { error: known || 'conflicting value', constraint: err.constraint } };
    // ON DELETE RESTRICT raises 23001; NO ACTION raises 23503 with "is still referenced".
    case '23001': return { status: 409, body: { error: 'resource is still referenced by other records', detail: err.detail } };
    case '23503': {
      const referenced = /is (still )?referenced/.test(err.detail || '');
      return referenced
        ? { status: 409, body: { error: 'resource is still referenced by other records', detail: err.detail } }
        : { status: 422, body: { error: 'referenced record does not exist', detail: err.detail } };
    }
    case '23514': return { status: 422, body: { error: known || err.message } };
    case '23502': return { status: 422, body: { error: `missing required field ${err.column || ''}`.trim() } };
    case '22P02':
    case '22007':
    case '22008':
    case '22003': return { status: 400, body: { error: err.message } };
    case '57014': return { status: 503, body: { error: 'database query timed out' } };
    default: return { status: 500, body: { error: 'internal server error' } };
  }
}

export function errorMiddleware(logger) {
  // eslint-disable-next-line no-unused-vars
  return (err, req, res, next) => {
    const { status, body } = toHttp(err);
    if (status >= 500) logger.error({ err, path: req.path }, 'request failed');
    res.status(status).json(body);
  };
}

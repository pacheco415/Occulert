const { json } = require('./responses');

const PRODUCTION_REF = 'wbsynfcjpwlgdzioqpoa';
const PREVIEW_ERROR = 'preview_database_not_configured';

// Never infer deployment identity from a request header, URL or branch name.
// Reject aliases and malformed settings in previews, including the live project.
function previewDatabaseBlocked(env = process.env) {
  if (env.VERCEL_ENV !== 'preview') return false;
  try {
    const url = new URL(env.SUPABASE_URL);
    const project = /^([a-z0-9-]+)\.supabase\.co$/.exec(url.hostname);
    return !project || project[1] === PRODUCTION_REF || url.protocol !== 'https:'
      || Boolean(url.port || url.username || url.password || url.search || url.hash)
      || url.pathname !== '/';
  } catch {
    return true;
  }
}

function rejectUnsafePreview(response) {
  if (!previewDatabaseBlocked()) return false;
  json(response, 503, { ok: false, error: PREVIEW_ERROR });
  return true;
}

module.exports = { PRODUCTION_REF, PREVIEW_ERROR, previewDatabaseBlocked, rejectUnsafePreview };

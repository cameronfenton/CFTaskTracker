// Converts browser-level fetch failures (TypeError: "Failed to fetch") into an
// actionable message. A TypeError means the request never got an HTTP response:
// the API is down, or the browser blocked the call as cross-origin (CORS) —
// which happens when the page is opened at an origin the API does not allow
// (e.g. http://127.0.0.1:3001 while the API only allows http://localhost:3001).
export function friendlyFetchError(error, apiBase = '') {
  if (error instanceof TypeError) {
    const where = apiBase ? ` at ${apiBase}` : '';
    return new Error(
      `Can't reach the server${where}: the request failed before any response arrived. `
      + 'The API may be stopped, or the browser blocked it as cross-origin (CORS). '
      + 'In development, open the app at exactly the origin the API allows (APP_ORIGIN) — '
      + 'http://localhost:3001, not http://127.0.0.1:3001.',
    );
  }
  return error;
}
/**
 * Secure serverless API proxy for Alpha Vantage stock API.
 * Protects API key server-side; only GET allowed. Set ALPHA_VANTAGE_KEY in Vercel env.
 */

const ALPHA_VANTAGE_BASE = 'https://www.alphavantage.co/query';
const ALLOWED_ENDPOINTS = ['quote', 'search', 'daily'];

// Endpoint → Alpha Vantage function name
const ENDPOINT_MAP = {
  quote: 'GLOBAL_QUOTE',
  search: 'SYMBOL_SEARCH',
  daily: 'TIME_SERIES_DAILY',
};

/**
 * Sets CORS headers on the response so frontend can call this proxy from the browser.
 */
function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET');
}

/**
 * Sends a JSON response with status code and CORS headers.
 */
function sendJson(res, statusCode, body) {
  setCors(res);
  res.setHeader('Content-Type', 'application/json');
  res.status(statusCode).json(body);
}

/**
 * Validates endpoint and per-endpoint query params. Returns { ok: true } or { ok: false, status, message }.
 */
function validateParams(query) {
  const endpoint = query.endpoint;
  if (!endpoint || typeof endpoint !== 'string') {
    return { ok: false, status: 400, message: 'Missing required parameter: endpoint' };
  }
  const normalized = endpoint.trim().toLowerCase();
  if (!ALLOWED_ENDPOINTS.includes(normalized)) {
    return { ok: false, status: 400, message: `Invalid endpoint. Allowed: ${ALLOWED_ENDPOINTS.join(', ')}` };
  }

  if (normalized === 'quote' || normalized === 'daily') {
    const symbol = query.symbol;
    if (!symbol || typeof symbol !== 'string' || !symbol.trim()) {
      return { ok: false, status: 400, message: 'Missing or empty required parameter: symbol' };
    }
    return { ok: true, endpoint: normalized, symbol: symbol.trim() };
  }

  if (normalized === 'search') {
    const keywords = query.keywords;
    if (!keywords || typeof keywords !== 'string' || !keywords.trim()) {
      return { ok: false, status: 400, message: 'Missing or empty required parameter: keywords' };
    }
    return { ok: true, endpoint: normalized, keywords: keywords.trim() };
  }

  return { ok: false, status: 400, message: 'Invalid endpoint' };
}

/**
 * Builds the Alpha Vantage request URL for the given validated params and API key.
 */
function buildUrl(validated, apiKey) {
  const params = new URLSearchParams();
  const fn = ENDPOINT_MAP[validated.endpoint];
  params.set('function', fn);
  params.set('apikey', apiKey);

  if (validated.endpoint === 'quote' || validated.endpoint === 'daily') {
    params.set('symbol', validated.symbol);
  }
  if (validated.endpoint === 'search') {
    params.set('keywords', validated.keywords);
  }
  if (validated.endpoint === 'daily') {
    params.set('outputsize', 'compact');
  }

  return `${ALPHA_VANTAGE_BASE}?${params.toString()}`;
}

/**
 * Checks Alpha Vantage JSON for Error Message, Note, or Information and returns appropriate status and message.
 */
function checkAlphaVantageError(data) {
  if (data['Error Message']) {
    return { isError: true, status: 400, message: data['Error Message'] };
  }
  if (data.Note) {
    return { isError: true, status: 429, message: 'Too many requests; try again later.' };
  }
  if (data.Information) {
    const info = String(data.Information);
    if (/rate limit|per minute|per day/i.test(info)) {
      return { isError: true, status: 429, message: 'Too many requests; try again later.' };
    }
    return { isError: true, status: 502, message: 'Stock data service returned an error.' };
  }
  return { isError: false };
}

/**
 * Vercel serverless handler: secure proxy to Alpha Vantage (quote, search, daily).
 */
export default async function handler(req, res) {
  const query = req.query || {};
  console.log('[api/stock] Request', { method: req.method, query: { ...query } });

  // Only GET allowed
  if (req.method !== 'GET') {
    console.log('[api/stock] Rejected: method not allowed');
    sendJson(res, 405, { error: 'Method not allowed' });
    return;
  }

  // API key must be set in Vercel Environment Variables (ALPHA_VANTAGE_KEY)
  const apiKey = process.env.ALPHA_VANTAGE_KEY;
  const hasKey = !!(apiKey && typeof apiKey === 'string' && apiKey.trim());
  console.log('[api/stock] API key present:', hasKey);
  if (!hasKey) {
    sendJson(res, 500, { error: 'Server configuration error' });
    return;
  }

  const validation = validateParams(query);
  if (!validation.ok) {
    console.log('[api/stock] Validation failed', { status: validation.status, message: validation.message });
    sendJson(res, validation.status, { error: validation.message });
    return;
  }
  console.log('[api/stock] Validation ok', { endpoint: validation.endpoint, symbol: validation.symbol, keywords: validation.keywords });

  const url = buildUrl(validation, apiKey.trim());
  const safeUrl = url.replace(/apikey=[^&]+/, 'apikey=***');
  console.log('[api/stock] Fetching', safeUrl);

  let data;
  try {
    const response = await fetch(url);
    console.log('[api/stock] Alpha Vantage response status:', response.status);
    const text = await response.text();
    try {
      data = JSON.parse(text);
    } catch (parseErr) {
      console.log('[api/stock] JSON parse failed', { textLength: text.length, preview: text.slice(0, 200) });
      sendJson(res, 502, { error: 'Invalid response from stock data service' });
      return;
    }
  } catch (err) {
    console.log('[api/stock] Network/fetch error', { message: err.message, name: err.name });
    sendJson(res, 502, { error: 'Unable to reach stock data service' });
    return;
  }

  const errorResult = checkAlphaVantageError(data);
  if (errorResult.isError) {
    console.log('[api/stock] Alpha Vantage error response', { status: errorResult.status, message: errorResult.message, keys: Object.keys(data) });
    sendJson(res, errorResult.status, { error: errorResult.message });
    return;
  }

  const dataKeys = Object.keys(data);
  console.log('[api/stock] Success', { responseKeys: dataKeys });
  setCors(res);
  res.setHeader('Content-Type', 'application/json');
  res.status(200).json(data);
}

import { logDebug } from '../../log.js';

// Loom's GraphQL answers HTTP 200 with {"data":{"getVideo":null}} when it will not show a
// video to the requester: the id is wrong, the video was deleted, or it is only viewable with
// a Loom session (workspace / specific-people privacy). Shown to the user when every source
// (anonymous GraphQL, signed-in GraphQL, embed page) comes back empty.
export const LOOM_UNAVAILABLE_MESSAGE =
  'Loom did not return this video. It may be private, limited to a Loom workspace, or deleted. ' +
  'If it plays on loom.com, sign in to loom.com in this browser and try again; otherwise ask the course owner to share it.';

export const LOOM_GRAPHQL_QUERIES = {
  GetVideoSSR: `
    query GetVideoSSR($videoId: ID!, $password: String) {
      getVideo(id: $videoId, password: $password) {
        __typename
        ... on PrivateVideo {
          id
          status
          message
          __typename
        }
        ... on VideoPasswordMissingOrIncorrect {
          id
          message
          __typename
        }
        ... on RegularUserVideo {
          id
          __typename
          createdAt
          description
          download_enabled
          folder_id
          is_protected
          needs_password
          owner {
            display_name
            __typename
          }
          privacy
          s3_id
          name
          video_properties {
            duration
            height
            width
          }
        }
      }
    }\n`,
};

// Match Loom's current web client version so GraphQL accepts our requests.
export const LOOM_APOLLO_VERSION = '743c46d';

export async function callLoomGraphqlApi({ operations, videoId, password, credentials }) {
  logDebug('🔍 callLoomGraphqlApi called with:', {
    operations,
    videoId,
    password: password ? '***' : null,
    credentials: credentials || 'default',
  });

  const payloadOperations = operations.map((operationName) => ({
    operationName,
    variables: {
      videoId,
      password,
    },
    query: LOOM_GRAPHQL_QUERIES[operationName],
  }));
  const payload = payloadOperations.length === 1 ? payloadOperations[0] : payloadOperations;
  const body = JSON.stringify(payload);

  logDebug('📤 GraphQL request body:', body);

  try {
    logDebug('🌐 Making fetch request to Loom GraphQL...');
    const response = await fetch('https://www.loom.com/graphql', {
      method: 'POST',
      ...(credentials ? { credentials } : {}),
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        Referer: 'https://www.loom.com/',
        Origin: 'https://www.loom.com',
        'x-loom-request-source': `loom_web_${LOOM_APOLLO_VERSION}`,
        'apollographql-client-name': 'web',
        'apollographql-client-version': LOOM_APOLLO_VERSION,
      },
      body,
    });

    logDebug('📥 GraphQL response status:', response.status, response.statusText);

    if (!response.ok) {
      let errorBody = null;
      try {
        errorBody = await response.text();
      } catch (_) {
        errorBody = null;
      }
      if (errorBody) {
        console.error('❌ GraphQL error response body:', errorBody);
      }
      throw new Error(
        `GraphQL request failed: ${response.status} ${response.statusText}${errorBody ? ` - ${errorBody}` : ''}`
      );
    }

    const jsonResponse = await response.json();
    logDebug('✅ GraphQL response data:', jsonResponse);
    return jsonResponse;
  } catch (error) {
    console.error('❌ GraphQL request error:', error);
    throw error;
  }
}

/**
 * Resolve getVideo for a Loom id. Tries, in order:
 *   1. anonymous GraphQL (the long-standing path),
 *   2. GraphQL with the browser's Loom cookies (credentials: "include") for videos that are
 *      only visible to a signed-in viewer,
 *   3. the Apollo state embedded in https://www.loom.com/embed/<id>.
 * Returns { metadata: null } instead of throwing when Loom returns nothing usable.
 */
export async function resolveLoomVideoMetadata({ videoId, password = null }) {
  for (const credentials of [undefined, 'include']) {
    try {
      const response = await callLoomGraphqlApi({
        operations: ['GetVideoSSR'],
        videoId,
        password,
        credentials,
      });
      const metadata = response?.data?.getVideo || null;
      if (metadata) return { metadata, cdnUrl: null };
      console.warn(
        `⚠️ Loom GraphQL returned no video (${credentials ? 'signed-in' : 'anonymous'})`,
        response?.errors || ''
      );
    } catch (error) {
      console.warn(
        `⚠️ Loom GraphQL request failed (${credentials ? 'signed-in' : 'anonymous'}):`,
        error?.message || error
      );
    }
  }

  const fromEmbed = await fetchLoomEmbedPageState(videoId);
  if (fromEmbed?.metadata) return fromEmbed;
  return { metadata: null, cdnUrl: null };
}

export async function fetchLoomEmbedPageState(videoId) {
  try {
    const response = await fetch(`https://www.loom.com/embed/${videoId}`, {
      credentials: 'include',
    });
    if (!response.ok) {
      console.warn(`⚠️ Loom embed page returned ${response.status}`);
      return null;
    }
    return parseLoomEmbedApolloState(await response.text(), videoId);
  } catch (error) {
    console.warn('⚠️ Loom embed page fallback failed:', error?.message || error);
    return null;
  }
}

/**
 * Read getVideo and the signed CDN playlist URL out of window.__APOLLO_STATE__ on a Loom
 * share/embed page. Returns null when the page has no usable state.
 */
export function parseLoomEmbedApolloState(html, videoId) {
  if (typeof html !== 'string') return null;
  const match = html.match(/window\.__APOLLO_STATE__\s*=\s*(\{[\s\S]*?\})\s*;?\s*<\/script>/);
  if (!match) return null;
  let state;
  try {
    state = JSON.parse(match[1]);
  } catch (_) {
    return null;
  }
  const resolve = (value) =>
    value && typeof value === 'object' && typeof value.__ref === 'string'
      ? state[value.__ref] || null
      : value || null;

  const root = state?.ROOT_QUERY || {};
  const key = Object.keys(root).find((k) => {
    if (!k.startsWith('getVideo(')) return false;
    try {
      const args = JSON.parse(k.slice('getVideo('.length, -1));
      // The page renders without the user's password, so match on the id only.
      return args.id === videoId;
    } catch (_) {
      return k.includes(videoId);
    }
  });
  const video = key ? resolve(root[key]) : null;
  if (!video || typeof video !== 'object') return null;

  const metadata = { ...video, owner: resolve(video.owner) };
  let cdnUrl = null;
  for (const mime of ['M3U8', 'DASH']) {
    const cdnKey = Object.keys(video).find(
      (k) => k.startsWith('nullableRawCdnUrl(') && k.includes(`"${mime}"`)
    );
    const payload = cdnKey ? resolve(video[cdnKey]) : null;
    if (payload?.url) {
      cdnUrl = payload.url;
      break;
    }
  }
  return { metadata, cdnUrl };
}

export async function callLoomUrlApi({ endpoint, videoId, password, uuidv4 }) {
  logDebug('🔍 callLoomUrlApi called with:', {
    endpoint,
    videoId,
    password: password ? '***' : null,
  });

  try {
    const requestBody = {
      anonID: uuidv4 ? uuidv4() : null,
      deviceID: null,
      force_original: false,
      password: password,
    };

    logDebug(`📤 ${endpoint} request body:`, requestBody);

    const requestUrl = `https://www.loom.com/api/campaigns/sessions/${videoId}/${endpoint}`;
    logDebug(`🌐 Making request to: ${requestUrl}`);

    const response = await fetch(requestUrl, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        Referer: 'https://www.loom.com/',
        Origin: 'https://www.loom.com',
      },
      body: JSON.stringify(requestBody),
    });

    logDebug(`📥 ${endpoint} response status:`, response.status, response.statusText);

    if (response.status === 204) {
      logDebug(`✅ ${endpoint} returned no content, as expected.`);
      return null;
    }

    if (!response.ok) {
      const responseText = await response.text();
      if (endpoint === 'transcoded-url') {
        console.warn(`⚠️ ${endpoint} error response body:`, responseText);
      } else {
        console.error(`❌ ${endpoint} error response body:`, responseText);
      }
      throw new Error(`${endpoint} request failed: ${response.status} ${response.statusText}`);
    }

    const json = await response.json();
    logDebug(`✅ ${endpoint} response:`, json);

    if (!json.url) {
      console.warn(`⚠️ ${endpoint} response missing URL field:`, json);
      return null;
    }

    return json.url;
  } catch (error) {
    console.error(`❌ ${endpoint} request error:`, error);
    throw error;
  }
}

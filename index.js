const PATCH_FLAG = '__stChatu8RequestPatchFetchPatched';
const ORIGINAL_PLUGIN_MARK = /third-party\/st-chatu8\//i;
const EXCLUDED_PATCH_MARK = /third-party\/st-chatu8-request(?:fix|-patch)\//i;
const CHAT_COMPLETIONS_ENDPOINT = '/chat/completions';
const V1_CHAT_COMPLETIONS_ENDPOINT = '/v1/chat/completions';

function isObject(value) {
    return value && typeof value === 'object' && !Array.isArray(value);
}

function stripKnownCompletionEndpoint(url) {
    let normalized = String(url || '').trim().replace(/\/+$/, '');
    normalized = normalized.replace(/\/(?:v1\/)?chat\/completions(?:\/v1\/chat\/completions)+$/i, V1_CHAT_COMPLETIONS_ENDPOINT);
    normalized = normalized.replace(/\/(?:v1\/)?(?:chat\/)?completions$/i, '/v1');
    return normalized.replace(/\/+$/, '');
}

function normalizeProxyBaseUrl(url) {
    const stripped = stripKnownCompletionEndpoint(url);
    return /\/v1$/i.test(stripped) ? stripped : `${stripped}/v1`;
}

function normalizeDirectEndpointUrl(url) {
    const stripped = stripKnownCompletionEndpoint(url);
    if (/\/v1\/chat\/completions$/i.test(stripped)) {
        return stripped;
    }
    return /\/v1$/i.test(stripped) ? `${stripped}${CHAT_COMPLETIONS_ENDPOINT}` : `${stripped}${V1_CHAT_COMPLETIONS_ENDPOINT}`;
}

function requestComesFromOriginalPlugin() {
    try {
        const stack = String(new Error().stack || '').replaceAll('\\', '/');
        return ORIGINAL_PLUGIN_MARK.test(stack) && !EXCLUDED_PATCH_MARK.test(stack);
    } catch {
        return false;
    }
}

function getRequestBody(init) {
    if (!init || typeof init.body !== 'string') {
        return null;
    }

    try {
        const body = JSON.parse(init.body);
        return isObject(body) ? body : null;
    } catch {
        return null;
    }
}

function cloneInitWithBody(init, body) {
    return {
        ...init,
        body: JSON.stringify(body),
    };
}

async function improveWeakProxyErrorResponse(response, apiUrl) {
    try {
        const json = await response.clone().json();
        const message = json?.error?.message ?? json?.error;
        const weakMessage = message === undefined || message === null || String(message).trim() === '' || String(message).trim() === '<none>';

        if (!json?.error || !weakMessage) {
            return response;
        }

        const fixedJson = {
            ...json,
            error: {
                ...(isObject(json.error) ? json.error : {}),
                message: `Upstream returned an empty error through the SillyTavern proxy. Normalized API Base URL: ${apiUrl}. Check API key, model name, content policy, or the SillyTavern server console for the upstream response body.`,
            },
        };

        return new Response(JSON.stringify(fixedJson), {
            status: response.status,
            statusText: response.statusText,
            headers: response.headers,
        });
    } catch {
        return response;
    }
}

if (!window[PATCH_FLAG]) {
    window[PATCH_FLAG] = true;
    const originalFetch = window.fetch.bind(window);

    window.fetch = function stChatu8RequestPatchFetch(input, init = undefined) {
        if (!requestComesFromOriginalPlugin()) {
            return originalFetch(input, init);
        }

        const url = typeof input === 'string' ? input : input?.url;
        const body = getRequestBody(init);

        if (url === '/api/backends/chat-completions/generate' && body?.chat_completion_source === 'custom' && body.custom_url) {
            const fixedBody = {
                ...body,
                custom_url: normalizeProxyBaseUrl(body.custom_url),
            };

            if (fixedBody.custom_url !== body.custom_url) {
                console.info('[st-chatu8-request-patch] normalized proxy API URL:', body.custom_url, '=>', fixedBody.custom_url);
            }

            return originalFetch(input, cloneInitWithBody(init, fixedBody)).then(response => improveWeakProxyErrorResponse(response, fixedBody.custom_url));
        }

        if (typeof url === 'string' && body?.model && Array.isArray(body.messages) && /\/(?:v1\/)?chat\/completions(?:\/v1\/chat\/completions)?$/i.test(url)) {
            const fixedUrl = normalizeDirectEndpointUrl(url);

            if (fixedUrl !== url) {
                console.info('[st-chatu8-request-patch] normalized direct API URL:', url, '=>', fixedUrl);
                return originalFetch(fixedUrl, init);
            }
        }

        return originalFetch(input, init);
    };

    console.info('[st-chatu8-request-patch] request patch loaded');
}

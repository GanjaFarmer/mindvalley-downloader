let vimeoDnrReady = false;

export async function ensureVimeoDnrRules() {
  if (vimeoDnrReady) return;
  try {
    const rules = [
      {
        id: 21011,
        priority: 1,
        action: {
          type: 'modifyHeaders',
          requestHeaders: [
            { header: 'origin', operation: 'set', value: 'https://player.vimeo.com' },
            { header: 'referer', operation: 'set', value: 'https://player.vimeo.com/' },
          ],
        },
        condition: {
          requestDomains: ['vimeocdn.com'],
          resourceTypes: ['xmlhttprequest', 'media', 'other'],
        },
      },
      {
        id: 21012,
        priority: 1,
        action: {
          type: 'modifyHeaders',
          requestHeaders: [
            { header: 'origin', operation: 'set', value: 'https://player.vimeo.com' },
            { header: 'referer', operation: 'set', value: 'https://player.vimeo.com/' },
          ],
        },
        condition: {
          requestDomains: ['cloudfront.net'],
          resourceTypes: ['xmlhttprequest', 'media', 'other'],
        },
      },
      {
        id: 21021,
        priority: 1,
        action: {
          type: 'modifyHeaders',
          responseHeaders: [
            { header: 'access-control-allow-origin', operation: 'set', value: '*' },
            { header: 'access-control-expose-headers', operation: 'set', value: '*' },
            { header: 'timing-allow-origin', operation: 'set', value: '*' },
          ],
        },
        condition: {
          requestDomains: ['vimeocdn.com'],
          resourceTypes: ['xmlhttprequest', 'media', 'other'],
        },
      },
      {
        id: 21022,
        priority: 1,
        action: {
          type: 'modifyHeaders',
          responseHeaders: [
            { header: 'access-control-allow-origin', operation: 'set', value: '*' },
            { header: 'access-control-expose-headers', operation: 'set', value: '*' },
            { header: 'timing-allow-origin', operation: 'set', value: '*' },
          ],
        },
        condition: {
          requestDomains: ['cloudfront.net'],
          resourceTypes: ['xmlhttprequest', 'media', 'other'],
        },
      },
    ];
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: rules.map((rule) => rule.id),
      addRules: rules,
    });
    vimeoDnrReady = true;
    console.log('✅ DNR rules installed for Vimeo CDN hosts');
  } catch (error) {
    console.warn('⚠️ Failed to install Vimeo DNR rules:', error?.message || error);
  }
}

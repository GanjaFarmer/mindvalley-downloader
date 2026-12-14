export async function ensureDnrRules() {
  try {
    // YouTube: googlevideo.com (media) ---------------------------------------
    const rule = {
      id: 10001,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [
          { header: 'origin', operation: 'set', value: 'https://www.youtube.com' },
          { header: 'referer', operation: 'set', value: 'https://www.youtube.com/' }
        ]
      },
      condition: {
        requestDomains: ['googlevideo.com'],
        resourceTypes: ['xmlhttprequest', 'media', 'main_frame', 'other']
      }
    };
    // YouTube site calls -----------------------------------------------------
    const rule2 = {
      id: 10002,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [
          { header: 'origin', operation: 'set', value: 'https://www.youtube.com' },
          { header: 'referer', operation: 'set', value: 'https://www.youtube.com/' },
          { header: 'x-origin', operation: 'set', value: 'https://www.youtube.com' }
        ]
      },
      condition: {
        requestDomains: ['www.youtube.com'],
        resourceTypes: ['xmlhttprequest', 'other']
      }
    };
    // YouTube internal API ---------------------------------------------------
    const rule3 = {
      id: 10003,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [
          { header: 'origin', operation: 'set', value: 'https://www.youtube.com' },
          { header: 'referer', operation: 'set', value: 'https://www.youtube.com/' },
          { header: 'x-origin', operation: 'set', value: 'https://www.youtube.com' }
        ]
      },
      condition: {
        requestDomains: ['youtubei.googleapis.com'],
        resourceTypes: ['xmlhttprequest', 'other']
      }
    };

    // Mindvalley: HLS host (playlists + segments) --------------------------
    const skoolRuleManifest = {
      id: 10011,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [
          // Mindvalley courses run on home.mindvalley.com; the HLS host is picky about these.
          { header: 'origin', operation: 'set', value: 'https://home.mindvalley.com' },
          { header: 'referer', operation: 'set', value: 'https://home.mindvalley.com/' }
        ]
      },
      condition: {
        requestDomains: ['otfp.mindvalley.com'],
        resourceTypes: ['xmlhttprequest', 'media', 'other']
      }
    };

    // Mindvalley: assets API host (variant playlists) -----------------------
    // Some Mindvalley videos serve HLS playlists from assets.mindvalley.com and
    // respond with 404 when Origin/Referer don't match the app.
    const mindvalleyRuleAssets = {
      id: 10015,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [
          { header: 'origin', operation: 'set', value: 'https://home.mindvalley.com' },
          { header: 'referer', operation: 'set', value: 'https://home.mindvalley.com/' }
        ]
      },
      condition: {
        requestDomains: ['assets.mindvalley.com'],
        resourceTypes: ['xmlhttprequest', 'media', 'other']
      }
    };

    // Skool: Segment CDN host (TS/CMF segments) -----------------------------
    const skoolRuleSegments = {
      id: 10012,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [
          { header: 'origin', operation: 'set', value: 'https://www.skool.com' },
          { header: 'referer', operation: 'set', value: 'https://www.skool.com/' }
        ]
      },
      condition: {
        requestDomains: ['fastly.video.skool.com'],
        resourceTypes: ['xmlhttprequest', 'media', 'other']
      }
    };
    // Skool: Generic video host (catch-all for other subdomains) ------------
    const skoolRuleSegmentsGeneric = {
      id: 10013,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [
          { header: 'origin', operation: 'set', value: 'https://www.skool.com' },
          { header: 'referer', operation: 'set', value: 'https://www.skool.com/' }
        ]
      },
      condition: {
        requestDomains: ['video.skool.com'],
        resourceTypes: ['xmlhttprequest', 'media', 'other']
      }
    };
    // New: BunnyCDN VOD domains used by some Skool videos ------------------
    const skoolRuleBunny = {
      id: 10014,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [
          { header: 'origin', operation: 'set', value: 'https://www.skool.com' },
          { header: 'referer', operation: 'set', value: 'https://www.skool.com/' }
        ]
      },
      condition: {
        requestDomains: ['b-cdn.net'],
        resourceTypes: ['xmlhttprequest', 'media', 'other']
      }
    };

    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: [10001, 10002, 10003, 10011, 10012, 10013, 10014, 10015],
      addRules: [rule, rule2, rule3, skoolRuleManifest, mindvalleyRuleAssets]
    });
    console.log('✅ DNR rule installed for googlevideo headers');
    console.log('✅ DNR rule installed for youtubei headers');
    console.log('✅ DNR rules installed for Mindvalley HLS host (otfp.mindvalley.com)');
    console.log('✅ DNR rules installed for Mindvalley assets host (assets.mindvalley.com)');
    console.log('✅ DNR rule installed for BunnyCDN (b-cdn.net) video hosts');
  } catch (e) {
    console.warn('⚠️ Failed to install DNR rule:', e?.message);
  }
}

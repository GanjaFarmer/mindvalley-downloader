(function () {
  try {
    if (window.__serpMindvalleyTrackerInstalled) return;
    window.__serpMindvalleyTrackerInstalled = true;

    var isSubtitle = function (url) {
      return /(\.webvtt\.m3u8|\.vtt\.m3u8|webvtt|subtitle|captions)/i.test(String(url || ""));
    };

    var isM3u8 = function (url) {
      return /\.m3u8(\?|$)/i.test(String(url || "")) && !isSubtitle(url);
    };

    // startTime: when the request started (performance timeline shared with the content script), so
    // buffered entries of an earlier lesson in this single-page app can be told apart.
    var post = function (url, startTime) {
      try {
        if (!isM3u8(url)) return;
        var start = typeof startTime === "number" ? startTime : performance.now();
        window.postMessage({ source: "serp-mindvalley-tracker", url: String(url), startTime: start }, "*");
      } catch (_) {}
    };

    try {
      var origFetch = window.fetch;
      if (typeof origFetch === "function") {
        window.fetch = function (input, init) {
          try {
            var url = typeof input === "string" ? input : input && input.url;
            post(url);
          } catch (_) {}
          return origFetch.apply(this, arguments);
        };
      }
    } catch (_) {}

    try {
      var origOpen = XMLHttpRequest.prototype.open;
      var origSend = XMLHttpRequest.prototype.send;
      XMLHttpRequest.prototype.open = function (method, url) {
        try {
          this.__serpMindvalleyUrl = url;
        } catch (_) {}
        return origOpen.apply(this, arguments);
      };
      XMLHttpRequest.prototype.send = function () {
        try {
          post(this.__serpMindvalleyUrl);
        } catch (_) {}
        return origSend.apply(this, arguments);
      };
    } catch (_) {}

    try {
      if (typeof PerformanceObserver !== "undefined") {
        var observer = new PerformanceObserver(function (list) {
          try {
            var entries = list.getEntries() || [];
            for (var i = 0; i < entries.length; i += 1) {
              post(entries[i] && entries[i].name, entries[i] && entries[i].startTime);
            }
          } catch (_) {}
        });
        observer.observe({ type: "resource", buffered: true });
      }
    } catch (_) {}
  } catch (_) {}
})();

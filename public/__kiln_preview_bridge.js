/* Kiln preview telemetry bridge.
 *
 * Injected into generated apps by the Vite plugin (or inlined into srcdoc by
 * KilnPreviewPane). It forwards structured events to the workspace with
 * postMessage. It never reads localStorage or cookies, and it accepts commands
 * only from the parent window.
 */
(function kilnPreviewBridge() {
  if (window.__kilnPreviewBridge) return;
  window.__kilnPreviewBridge = true;

  var MAX_TEXT = 4000;
  var MAX_BUFFER = 80;
  var MAX_POSTS_PER_SECOND = 30;
  var lastRoute = '';
  var eventBuffer = [];
  var duplicateCounts = {};
  var duplicateKeyCount = 0;
  var postWindow = { at: Date.now(), count: 0, dropped: 0 };
  var inspectEnabled = false;
  var lastLayout = '';
  var clsTotal = 0;
  var lastClsPost = 0;
  var bridgeNonce = null;
  try {
    if (typeof window.__KILN_BRIDGE_NONCE === 'string' && window.__KILN_BRIDGE_NONCE.length >= 8) {
      bridgeNonce = window.__KILN_BRIDGE_NONCE;
    }
  } catch (error) {
    bridgeNonce = null;
  }
  var eventSequence = 0;
  var batchQueue = [];
  var batchTimer = null;
  var MAX_BATCH = 20;
  var BATCH_MS = 250;
  var MAX_SOURCE_DEPTH = 5;

  function isOpaque() {
    return location.protocol === 'about:' || location.origin === 'null';
  }

  function route() {
    var path = location.pathname || '/';
    if (path === 'srcdoc' || path === 'about:srcdoc') path = '/';
    if (isOpaque() && (location.hash || '').indexOf('#/') === 0) {
      return location.hash.slice(1);
    }
    return path + (location.search || '') + (location.hash || '');
  }

  function text(value, depth) {
    if (depth > 2) return '[object]';
    if (value instanceof Error) return value.name + ': ' + value.message + (value.stack ? '\n' + value.stack : '');
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'boolean' || value == null) return String(value);
    try {
      return JSON.stringify(value, function (key, item) {
        if (typeof item === 'function') return '[function]';
        if (typeof item === 'bigint') return String(item);
        return item;
      }).slice(0, MAX_TEXT);
    } catch (error) {
      return '[unserializable]';
    }
  }

  function formatArgs(args) {
    return Array.prototype.slice.call(args).map(function (value) {
      return text(value, 0);
    }).join(' ');
  }

  function post(type, payload) {
    var now = Date.now();
    if (now - postWindow.at >= 1000) {
      // Carry the previous window's dropped count so the parent learns that
      // telemetry was rate-limited instead of silently losing the signal.
      postWindow = { at: now, count: 0, dropped: postWindow.dropped };
    }
    if (postWindow.count >= MAX_POSTS_PER_SECOND) {
      postWindow.dropped += 1;
      return;
    }
    postWindow.count += 1;
    var body = payload || {};
    if (postWindow.dropped) {
      body.droppedSinceLastPost = postWindow.dropped;
      postWindow.dropped = 0;
    }
    var event = {
      source: 'kiln-preview',
      type: type,
      id: 'k' + (++eventSequence) + '-' + Date.now().toString(36),
      nonce: bridgeNonce,
      route: route(),
      url: location.href,
      at: new Date().toISOString(),
      payload: body,
    };
    eventBuffer.push(event);
    if (eventBuffer.length > MAX_BUFFER) eventBuffer.shift();
    try {
      window.parent.postMessage(event, '*');
    } catch (error) {
      /* the parent may have navigated away */
    }
    queueBatch(event);
  }

  // The batch carries the same event objects in one envelope. The individual
  // event remains for older panes; consumers dedupe by event.id.
  function queueBatch(event) {
    batchQueue.push(event);
    if (batchQueue.length > MAX_BATCH) batchQueue.splice(0, batchQueue.length - MAX_BATCH);
    if (batchTimer) return;
    batchTimer = setTimeout(flushBatch, BATCH_MS);
  }

  function flushBatch() {
    batchTimer = null;
    if (!batchQueue.length) return;
    var events = batchQueue.splice(0, MAX_BATCH);
    try {
      window.parent.postMessage(
        {
          source: 'kiln-preview',
          type: 'KILN_TELEMETRY_BATCH',
          nonce: bridgeNonce,
          route: route(),
          url: location.href,
          at: new Date().toISOString(),
          events: events,
          payload: { events: events },
        },
        '*',
      );
    } catch (error) {
      /* parent navigated away */
    }
  }

  function postCommand(type, payload) {
    try {
      window.parent.postMessage(
        {
          source: 'kiln-preview',
          type: type,
          nonce: bridgeNonce,
          route: route(),
          url: location.href,
          at: new Date().toISOString(),
          payload: payload || {},
        },
        '*',
      );
    } catch (error) {
      /* parent navigated away */
    }
  }

  // Console/network storms are deduplicated with an explicit repeat count and
  // a two-second per-key window. The native browser console still receives the
  // full stream; only Kiln's working memory is bounded.
  function postDeduped(type, payload) {
    var key = type + '|' + (payload.message || payload.url || '') + '|' + (payload.status || '');
    var now = Date.now();
    var entry = duplicateCounts[key];
    if (!entry) {
      if (duplicateKeyCount >= 200) {
        duplicateCounts = {};
        duplicateKeyCount = 0;
      }
      entry = duplicateCounts[key] = { count: 0, lastPostedAt: 0 };
      duplicateKeyCount += 1;
    }
    entry.count += 1;
    if (entry.lastPostedAt && now - entry.lastPostedAt < 2000) return;
    entry.lastPostedAt = now;
    payload.repeats = entry.count;
    post(type, payload);
  }

  function selectorFor(element) {
    if (!element || element.nodeType !== 1) return '';
    if (element.id) return '#' + element.id.replace(/[^a-zA-Z0-9_-]/g, '\\$&');
    var parts = [];
    var node = element;
    while (node && node.nodeType === 1 && parts.length < 5) {
      var tag = node.tagName.toLowerCase();
      if (tag === 'body' || tag === 'html') {
        parts.unshift(tag);
        break;
      }
      var parent = node.parentElement;
      if (!parent) {
        parts.unshift(tag);
        break;
      }
      var siblings = Array.prototype.filter.call(parent.children, function (entry) {
        return entry.tagName === node.tagName;
      });
      parts.unshift(
        siblings.length > 1
          ? tag + ':nth-of-type(' + (siblings.indexOf(node) + 1) + ')'
          : tag,
      );
      node = parent;
    }
    return parts.join(' > ');
  }

  function roleFor(element) {
    var explicit = element.getAttribute && element.getAttribute('role');
    if (explicit) return explicit;
    var tag = element.tagName;
    if (tag === 'A') return element.hasAttribute('href') ? 'link' : '';
    if (tag === 'BUTTON') return 'button';
    if (tag === 'INPUT') {
      var type = (element.type || 'text').toLowerCase();
      if (type === 'checkbox') return 'checkbox';
      if (type === 'radio') return 'radio';
      if (['submit', 'button', 'reset'].indexOf(type) >= 0) return 'button';
      return 'textbox';
    }
    if (tag === 'TEXTAREA') return 'textbox';
    if (tag === 'SELECT') return 'combobox';
    if (/^H[1-6]$/.test(tag)) return 'heading';
    if (tag === 'NAV') return 'navigation';
    if (tag === 'MAIN') return 'main';
    if (tag === 'HEADER') return 'banner';
    if (tag === 'FOOTER') return 'contentinfo';
    if (tag === 'IMG') return 'img';
    return '';
  }

  function nameFor(element) {
    if (!element) return '';
    var aria = element.getAttribute && element.getAttribute('aria-label');
    if (aria) return aria.slice(0, 200);
    var labelledBy = element.getAttribute && element.getAttribute('aria-labelledby');
    if (labelledBy) {
      return labelledBy
        .split(/\s+/)
        .map(function (id) {
          var node = document.getElementById(id);
          return node ? node.textContent || '' : '';
        })
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 200);
    }
    if (element.getAttribute && element.getAttribute('alt')) return element.getAttribute('alt').slice(0, 200);
    if (element.getAttribute && element.getAttribute('title')) return element.getAttribute('title').slice(0, 200);
    return String(element.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  }

  function componentHint(element) {
    var node = element;
    while (node) {
      var keys = Object.keys(node);
      for (var index = 0; index < keys.length; index += 1) {
        var key = keys[index];
        if (key.indexOf('__reactFiber$') === 0 || key.indexOf('__reactInternalInstance$') === 0) {
          var fiber = node[key];
          var type = fiber && (fiber.type || (fiber._debugOwner && fiber._debugOwner.type));
          if (typeof type === 'function' && type.name) return type.name;
          if (type && type.displayName) return type.displayName;
        }
        if (key.indexOf('__vueParentComponent') === 0) {
          var component = node[key];
          var vueType = component && (component.type || (component.parent && component.parent.type));
          if (vueType && vueType.__name) return vueType.__name;
          if (vueType && vueType.name) return vueType.name;
        }
      }
      node = node.parentElement;
    }
    return '';
  }

  function sourceFor(element) {
    var node = element;
    var depth = 0;
    while (node && node.nodeType === 1 && depth <= MAX_SOURCE_DEPTH) {
      var value = node.getAttribute && node.getAttribute('data-kiln-source');
      if (value) {
        var match = String(value).match(/^(.*):(\d+):(\d+)$/);
        if (match) {
          return {
            file: match[1].split('\\').join('/'),
            line: Math.max(1, Number(match[2]) || 1),
            col: Math.max(1, Number(match[3]) || 1),
          };
        }
      }
      node = node.parentElement;
      depth += 1;
    }
    return null;
  }

  function classFor(element) {
    var value = element.getAttribute && element.getAttribute('class');
    return value == null ? '' : String(value);
  }

  function outerHtmlFor(element) {
    try {
      var clone = element.cloneNode(true);
      clone.querySelectorAll('script,style,iframe,object,embed').forEach(function (node) {
        node.remove();
      });
      var nodes = [clone].concat(Array.prototype.slice.call(clone.querySelectorAll('*')));
      for (var index = 0; index < nodes.length; index += 1) {
        var attributes = Array.prototype.slice.call(nodes[index].attributes || []);
        for (var attributeIndex = 0; attributeIndex < attributes.length; attributeIndex += 1) {
          var name = attributes[attributeIndex].name.toLowerCase();
          if (name.indexOf('on') === 0 || name === 'srcdoc' || name === 'value') {
            nodes[index].removeAttribute(attributes[attributeIndex].name);
          }
        }
      }
      return String(clone.outerHTML || '').replace(/\s+/g, ' ').trim().slice(0, 500);
    } catch (error) {
      return '';
    }
  }

  function parentLayoutFor(element) {
    var parent = element && element.parentElement;
    if (!parent) return 'no parent element';
    var style = getComputedStyle(parent);
    if (String(style.display).indexOf('flex') >= 0) {
      return 'display: ' + style.display + '; flex-direction: ' + style.flexDirection +
        '; flex-wrap: ' + style.flexWrap + '; justify-content: ' + style.justifyContent +
        '; align-items: ' + style.alignItems + '; gap: ' + style.gap;
    }
    if (String(style.display).indexOf('grid') >= 0) {
      return 'display: ' + style.display + '; grid-template-columns: ' + style.gridTemplateColumns +
        '; grid-template-rows: ' + style.gridTemplateRows + '; gap: ' + style.gap;
    }
    return 'display: ' + style.display + '; position: ' + style.position +
      '; padding: ' + style.padding + '; gap: ' + style.gap;
  }

  function selectedContext(element) {
    var rect = element.getBoundingClientRect();
    var style = getComputedStyle(element);
    var tagName = element.tagName.toLowerCase();
    var textPreview = String(element.innerText || element.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    var box = {
      x: Math.round(rect.x),
      y: Math.round(rect.y),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    };
    var computedStyles = {
      display: style.display,
      position: style.position,
      flexDirection: style.flexDirection,
      gridTemplateColumns: style.gridTemplateColumns,
      padding: style.padding,
      margin: style.margin,
      gap: style.gap,
      width: style.width,
      height: style.height,
      fontSize: style.fontSize,
      fontWeight: style.fontWeight,
      color: style.color,
      backgroundColor: style.backgroundColor,
      borderRadius: style.borderRadius,
      zIndex: style.zIndex,
    };
    return {
      source: sourceFor(element),
      tagName: tagName,
      id: element.id || null,
      className: classFor(element),
      textPreview: textPreview,
      boundingBox: box,
      computedStyles: computedStyles,
      parentLayoutContext: parentLayoutFor(element),
      outerHtmlSnippet: outerHtmlFor(element),
      tag: tagName,
      role: roleFor(element),
      name: nameFor(element),
      text: String(element.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 300),
      selector: selectorFor(element),
      component: componentHint(element),
      rect: box,
      box: box,
      styles: computedStyles,
      computed: computedStyles,
    };
  }

  function postRoute() {
    var current = route();
    if (current === lastRoute) return;
    lastRoute = current;
    post('ROUTE_CHANGE', { route: current });
  }

  var originalError = console.error;
  var originalWarn = console.warn;
  console.error = function () {
    var message = formatArgs(arguments);
    if (/hydrat|did not match|server rendered html|text content does not match|server html/i.test(message)) {
      var componentStack = '';
      for (var index = 0; index < arguments.length; index += 1) {
        var value = arguments[index];
        if (value && typeof value === 'object' && typeof value.componentStack === 'string') {
          componentStack = value.componentStack.slice(0, 1200);
          break;
        }
      }
      postDeduped('HYDRATION_MISMATCH', {
        message: message,
        componentStack: componentStack,
        stack: componentStack,
      });
    } else {
      postDeduped('CONSOLE_ERROR', { message: message });
    }
    return originalError.apply(console, arguments);
  };
  console.warn = function () {
    postDeduped('CONSOLE_WARN', { message: formatArgs(arguments) });
    return originalWarn.apply(console, arguments);
  };

  window.addEventListener('error', function (event) {
    postDeduped('RUNTIME_EXCEPTION', {
      message: event.message || 'Uncaught error',
      stack: event.error && event.error.stack ? event.error.stack : '',
      source: event.filename || '',
      line: event.lineno || 0,
      column: event.colno || 0,
    });
  });

  window.addEventListener('unhandledrejection', function (event) {
    var reason = event.reason;
    postDeduped('RUNTIME_EXCEPTION', {
      message: 'Unhandled rejection: ' + text(reason, 0),
      stack: reason && reason.stack ? reason.stack : '',
    });
  });

  document.addEventListener('error', function (event) {
    var target = event.target;
    if (!target || target === window) return;
    var tag = target.tagName ? target.tagName.toLowerCase() : '';
    if (['img', 'script', 'link', 'video', 'audio', 'source', 'iframe'].indexOf(tag) < 0) return;
    postDeduped('ASSET_ERROR', {
      message: tag + ' failed to load',
      tag: tag,
      url: target.currentSrc || target.src || target.href || '',
    });
  }, true);

  function urlFor(resource) {
    if (!resource) return '';
    if (typeof resource === 'string') return resource;
    if (resource.url) return String(resource.url);
    try {
      return String(resource);
    } catch (error) {
      return '';
    }
  }

  if (window.fetch) {
    var originalFetch = window.fetch;
    window.fetch = function () {
      var args = arguments;
      var method = 'GET';
      var url = urlFor(args[0]);
      var startedAt = Date.now();
      try {
        method = (args[1] && args[1].method) || (args[0] && args[0].method) || 'GET';
      } catch (error) {
        method = 'GET';
      }
      var request;
      try {
        request = originalFetch.apply(this, args);
      } catch (error) {
        postDeduped('NETWORK_ERROR', {
          message: method + ' ' + url + ' request failed: ' + text(error, 0),
          method: method,
          url: url,
          durationMs: Date.now() - startedAt,
        });
        throw error;
      }
      return request.then(
        function (response) {
          var status = response && Number(response.status);
          if (status >= 400) {
            var failure = {
              message: method + ' ' + (response.url || url) + ' returned ' + status,
              status: status,
              method: method,
              url: response.url || url,
              durationMs: Date.now() - startedAt,
              resourceType: 'fetch',
            };
            try {
              response.clone().text().then(
                function (body) {
                  failure.snippet = String(body || '').slice(0, 300);
                  postDeduped('NETWORK_ERROR', failure);
                },
                function () {
                  postDeduped('NETWORK_ERROR', failure);
                },
              );
            } catch (error) {
              postDeduped('NETWORK_ERROR', failure);
            }
          }
          return response;
        },
        function (error) {
          postDeduped('NETWORK_ERROR', {
            message: method + ' ' + url + ' request failed: ' + text(error, 0),
            method: method,
            url: url,
            durationMs: Date.now() - startedAt,
            resourceType: 'fetch',
          });
          throw error;
        },
      );
    };
  }

  if (window.XMLHttpRequest) {
    var originalOpen = XMLHttpRequest.prototype.open;
    var originalSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (method, url) {
      this.__kilnMethod = method;
      this.__kilnUrl = url;
      return originalOpen.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function () {
      var xhr = this;
      xhr.__kilnStartedAt = Date.now();
      xhr.addEventListener('loadend', function () {
        if (xhr.status >= 400 || xhr.status === 0) {
          var snippet = '';
          try {
            snippet = typeof xhr.responseText === 'string' ? xhr.responseText.slice(0, 300) : '';
          } catch (error) {
            snippet = '';
          }
          postDeduped('NETWORK_ERROR', {
            message:
              (xhr.__kilnMethod || 'GET') + ' ' + (xhr.__kilnUrl || '') +
              (xhr.status ? ' returned ' + xhr.status : ' request failed'),
            status: xhr.status || 0,
            method: xhr.__kilnMethod || 'GET',
            url: urlFor(xhr.__kilnUrl),
            snippet: snippet,
            durationMs: Date.now() - (xhr.__kilnStartedAt || Date.now()),
            resourceType: 'xhr',
          });
        }
      });
      return originalSend.apply(this, arguments);
    };
  }

  if (window.history && history.pushState) {
    var push = history.pushState;
    var replace = history.replaceState;
    function historyPath(url) {
      if (!url) return route();
      var raw = String(url);
      try {
        var target = new URL(raw, location.href);
        return target.pathname + target.search + target.hash;
      } catch (error) {
        return raw.charAt(0) === '/' ? raw : '/' + raw;
      }
    }
    history.pushState = function (state, title, url) {
      if (isOpaque()) {
        // Opaque sandboxed frames cannot call pushState. Keep the route in the
        // hash so routers still navigate and the workspace route bar stays synced.
        if (url) location.hash = '#' + historyPath(url);
        postRoute();
        return undefined;
      }
      var result = push.apply(this, arguments);
      postRoute();
      return result;
    };
    history.replaceState = function (state, title, url) {
      if (isOpaque()) {
        if (url) location.replace('#' + historyPath(url));
        postRoute();
        return undefined;
      }
      var result = replace.apply(this, arguments);
      postRoute();
      return result;
    };
  }
  window.addEventListener('popstate', postRoute);
  window.addEventListener('hashchange', postRoute);

  var readySent = false;
  function checkReady() {
    if (readySent) return;
    var root = document.querySelector('#root, #app, #__next, [data-root]') || document.body;
    if (!root) return;
    var visible = (root.textContent || '').trim().length > 0 || root.querySelectorAll('*').length > 0;
    if (!visible) return;
    readySent = true;
    post('DOM_READY', {
      root: root.id || root.tagName.toLowerCase(),
      elements: root.querySelectorAll('*').length,
      textLength: (root.textContent || '').trim().length,
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', checkReady);
  } else {
    checkReady();
  }
  window.addEventListener('load', checkReady);
  if (window.MutationObserver) {
    var observer = new MutationObserver(checkReady);
    observer.observe(document.documentElement, { childList: true, subtree: true });
    setTimeout(function () {
      observer.disconnect();
    }, 10000);
  }
  setTimeout(checkReady, 0);

  function scanMedia() {
    var images = document.images || [];
    for (var index = 0; index < images.length && index < 40; index += 1) {
      var image = images[index];
      if (image.complete && image.naturalWidth === 0) {
        postDeduped('ASSET_ERROR', {
          message: 'img is complete with naturalWidth 0',
          tag: 'img',
          url: image.currentSrc || image.src || '',
        });
      }
    }
  }

  var layoutScheduled = false;
  function layoutSnapshot() {
    layoutScheduled = false;
    var root = document.querySelector('#root, #app, #__next, [data-root]') || document.body;
    var textLength = root ? String(root.textContent || '').replace(/\s+/g, '').length : 0;
    var visibleElements = root ? root.querySelectorAll('*').length : 0;
    var scrollWidth = Math.max(
      document.documentElement.scrollWidth || 0,
      document.body ? document.body.scrollWidth : 0,
    );
    var viewportWidth =
      (window.visualViewport && Math.round(window.visualViewport.width)) ||
      document.documentElement.clientWidth ||
      window.innerWidth;
    var viewportHeight =
      (window.visualViewport && Math.round(window.visualViewport.height)) ||
      window.innerHeight;
    var status = {
      route: route(),
      viewportWidth: viewportWidth,
      viewportHeight: viewportHeight,
      scrollWidth: scrollWidth,
      horizontalOverflow: scrollWidth > viewportWidth + 1,
      rootFound: Boolean(root),
      textLength: textLength,
      elements: visibleElements,
      blank: textLength === 0 && visibleElements <= 1,
      cls: Math.round(clsTotal * 1000) / 1000,
    };
    var signature = JSON.stringify(status);
    if (signature === lastLayout) return;
    lastLayout = signature;
    post('LAYOUT_HEALTH', {
      route: status.route,
      viewport: { width: status.viewportWidth, height: status.viewportHeight },
      horizontalOverflow: status.horizontalOverflow,
      rootVisible: !status.blank,
      textLength: status.textLength,
      elements: status.elements,
      scrollWidth: status.scrollWidth,
      cls: status.cls,
    });
  }
  function scheduleLayout() {
    if (layoutScheduled) return;
    layoutScheduled = true;
    if (window.requestAnimationFrame) requestAnimationFrame(layoutSnapshot);
    else setTimeout(layoutSnapshot, 0);
  }

  if (window.PerformanceObserver) {
    try {
      var clsObserver = new PerformanceObserver(function (list) {
        var entries = list.getEntries();
        for (var index = 0; index < entries.length; index += 1) {
          if (!entries[index].hadRecentInput) clsTotal += entries[index].value || 0;
        }
        var now = Date.now();
        if (clsTotal > 0.1 && now - lastClsPost > 5000) {
          lastClsPost = now;
          post('CLS_SPIKE', {
            value: Math.round(clsTotal * 1000) / 1000,
            cls: Math.round(clsTotal * 1000) / 1000,
            route: route(),
          });
        }
      });
      clsObserver.observe({ type: 'layout-shift', buffered: true });
    } catch (error) {
      /* layout-shift is not supported by every browser engine */
    }
  }

  window.addEventListener('resize', scheduleLayout);
  window.addEventListener('load', function () {
    scanMedia();
    scheduleLayout();
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(scheduleLayout, scheduleLayout);
  });
  scheduleLayout();
  scanMedia();

  var inspectorHost = null;
  var inspectorBox = null;
  var inspectorPill = null;
  var hoveredTarget = null;
  var hoverEvent = null;
  var hoverScheduled = false;

  function ensureInspectorOverlay() {
    if (inspectorHost && inspectorHost.isConnected) return;
    inspectorHost = document.createElement('div');
    inspectorHost.id = 'kiln-inspector-overlay';
    inspectorHost.setAttribute('aria-hidden', 'true');
    inspectorHost.style.cssText =
      'all: initial; position: fixed; inset: 0; width: 0; height: 0; pointer-events: none; z-index: 2147483647;';
    var shadow = inspectorHost.attachShadow({ mode: 'open' });
    shadow.innerHTML =
      '<style>' +
      ':host{all:initial}' +
      '.box{position:fixed;box-sizing:border-box;border:2px solid #ff7a3d;background:rgba(255,122,61,.12);border-radius:4px;pointer-events:none;display:none}' +
      '.pill{position:fixed;box-sizing:border-box;max-width:70vw;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:4px 7px;border-radius:5px;background:#1a120d;color:#ffb35c;border:1px solid rgba(255,122,61,.55);font:11px/1.25 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;pointer-events:none;display:none;box-shadow:0 8px 24px -12px #000}' +
      '</style><div class="box" data-kiln-inspector-box></div><div class="pill" data-kiln-inspector-pill></div>';
    (document.documentElement || document.body).appendChild(inspectorHost);
    inspectorBox = shadow.querySelector('[data-kiln-inspector-box]');
    inspectorPill = shadow.querySelector('[data-kiln-inspector-pill]');
  }

  function hideInspectorOverlay() {
    if (inspectorBox) inspectorBox.style.display = 'none';
    if (inspectorPill) inspectorPill.style.display = 'none';
    hoveredTarget = null;
  }

  function paintInspector(target) {
    if (!inspectEnabled || !target || target.nodeType !== 1 || target === inspectorHost) {
      hideInspectorOverlay();
      return;
    }
    ensureInspectorOverlay();
    var rect = target.getBoundingClientRect();
    inspectorBox.style.display = 'block';
    inspectorBox.style.left = rect.left + 'px';
    inspectorBox.style.top = rect.top + 'px';
    inspectorBox.style.width = Math.max(0, rect.width) + 'px';
    inspectorBox.style.height = Math.max(0, rect.height) + 'px';
    var source = sourceFor(target);
    inspectorPill.textContent =
      '<' + target.tagName.toLowerCase() + '>' +
      (source ? ' ' + source.file + ':' + source.line : ' · no source map');
    inspectorPill.style.display = 'block';
    inspectorPill.style.left = Math.max(4, Math.min(rect.left, window.innerWidth - 260)) + 'px';
    inspectorPill.style.top = Math.max(4, Math.min(rect.bottom + 6, window.innerHeight - 28)) + 'px';
  }

  function onInspectorMouseMove(event) {
    if (!inspectEnabled) return;
    hoverEvent = event;
    if (hoverScheduled) return;
    hoverScheduled = true;
    var run = function () {
      hoverScheduled = false;
      var target = hoverEvent && hoverEvent.target;
      if (!target || target === inspectorHost || target === hoveredTarget || target.nodeType !== 1) return;
      hoveredTarget = target;
      paintInspector(target);
    };
    if (window.requestAnimationFrame) window.requestAnimationFrame(run);
    else setTimeout(run, 16);
  }

  function setInspect(enabled) {
    inspectEnabled = enabled === true;
    if (inspectEnabled) ensureInspectorOverlay();
    else hideInspectorOverlay();
    document.documentElement.style.cursor = inspectEnabled ? 'crosshair' : '';
    post('INSPECTOR_STATE', { enabled: inspectEnabled });
    postCommand('KILN_INSPECTOR_STATE', { enabled: inspectEnabled, nonce: bridgeNonce });
  }

  window.addEventListener('mousemove', onInspectorMouseMove, true);

  document.addEventListener('click', function (event) {
    if (!inspectEnabled) return;
    var element = event.target;
    if (!element || element === inspectorHost || element.nodeType !== 1) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.stopImmediatePropagation) event.stopImmediatePropagation();
    var context = selectedContext(element);
    context.route = route();
    if (window.__kilnPreviewTelemetry) window.__kilnPreviewTelemetry.selected = context;
    post('ELEMENT_SELECTED', context);
    postCommand('KILN_ELEMENT_SELECTED', context);
    setInspect(false);
  }, true);

  window.addEventListener('keydown', function (event) {
    if ((event.metaKey || event.ctrlKey) && event.shiftKey && String(event.key).toLowerCase() === 'c') {
      event.preventDefault();
      setInspect(!inspectEnabled);
    } else if (event.key === 'Escape' && inspectEnabled) {
      setInspect(false);
    }
  }, true);

  window.__kilnPreviewTelemetry = {
    events: eventBuffer,
    inspect: setInspect,
    layout: layoutSnapshot,
    selected: null,
    get nonce() {
      return bridgeNonce;
    },
    setNonce: function (value) {
      if (typeof value === 'string' && value.length >= 8) bridgeNonce = value;
      return bridgeNonce;
    },
  };

  function authorized(data) {
    return Boolean(bridgeNonce) && Boolean(data) && data.nonce === bridgeNonce;
  }

  window.addEventListener('message', function (event) {
    if (event.source !== window.parent) return;
    var data = event.data;
    if (!data || data.source !== 'kiln-preview-parent') return;
    try {
      if (data.type === 'KILN_BRIDGE_INIT') {
        if (bridgeNonce && data.nonce !== bridgeNonce) return;
        if (typeof data.nonce === 'string' && data.nonce.length >= 8) bridgeNonce = data.nonce;
        postCommand('KILN_BRIDGE_READY', { nonce: bridgeNonce });
        return;
      }
      if (data.type === 'KILN_INSPECTOR_TOGGLE') {
        if (!authorized(data)) return;
        setInspect((data.payload && data.payload.enabled === true) || data.enabled === true);
        return;
      }
      // Legacy parent commands remain usable in standalone dev iframes that
      // never completed a handshake, but are rejected once a nonce is pinned.
      if (bridgeNonce && !authorized(data)) return;
      if (data.type === 'back') history.back();
      else if (data.type === 'forward') history.forward();
      else if (data.type === 'reload') location.reload();
      else if (data.type === 'navigate' && typeof data.path === 'string') {
        var path = data.path.charAt(0) === '/' ? data.path : '/' + data.path;
        if (isOpaque()) {
          // A sandboxed document has an opaque origin; pushState throws.
          // The hash still gives the user and the bridge a synced route.
          location.hash = path;
          postRoute();
        } else {
          var target = new URL(path, location.href);
          if (target.origin === location.origin) {
            history.pushState({}, '', target.pathname + target.search + target.hash);
            window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
            postRoute();
          } else {
            location.assign(target.toString());
          }
        }
      } else if (data.type === 'inspect') {
        setInspect(data.enabled === true);
      } else if (data.type === 'layout') {
        layoutSnapshot();
      } else if (data.type === 'ping') {
        post('DOM_READY', { root: 'ping', elements: 0, textLength: 0 });
      }
    } catch (error) {
      /* invalid parent command */
    }
  });
})();

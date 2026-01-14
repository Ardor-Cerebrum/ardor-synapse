// Ardor Synapse Bridge - ES Module
const BRIDGE_VERSION = '2.4.0';

// --- Constants & State ---
const ARDOR_ID_ATTR = 'data-ardor-id';
let nextId = 1;
let inspectorEnabled = false;
let overlay = null;
let resizeObserver = null;
let mutationObserver = null;
let isInitialized = false;
let handshakeInterval = null;
let heightInterval = null;

// --- Init Overlay ---
function createOverlay() {
  if (overlay) return;
  overlay = document.createElement('div');
  overlay.id = 'ardor-overlay';
  Object.assign(overlay.style, {
    position: 'fixed',
    pointerEvents: 'none',
    background: 'rgba(59, 130, 246, 0.2)',
    border: '2px solid #3b82f6',
    zIndex: '999999',
    display: 'none',
    transition: 'all 0.05s ease',
    boxSizing: 'border-box'
  });

  document.body.appendChild(overlay);
}

// --- Communication (v2.1.2 Protocol) ---
function sendMessage(event, data) {
  if (window.parent) {
    window.parent.postMessage({
      type: 'ARDOR_BRIDGE',
      event: event,
      data: data
    }, '*');
  }
}

// --- Helpers ---
function ensureArdorId(el) {
  if (!el) return null;
  if (!el.hasAttribute(ARDOR_ID_ATTR)) {
    el.setAttribute(ARDOR_ID_ATTR, `el-${nextId++}`);
  }
  return el.getAttribute(ARDOR_ID_ATTR);
}

function getComputedStyles(el) {
  const style = window.getComputedStyle(el);
  return {
    color: style.color,
    backgroundColor: style.backgroundColor,
    fontSize: style.fontSize,
    fontWeight: style.fontWeight,
    fontFamily: style.fontFamily,
    padding: style.padding,
    margin: style.margin,
    display: style.display,
    flexDirection: style.flexDirection,
    justifyContent: style.justifyContent,
    alignItems: style.alignItems,
    width: style.width,
    height: style.height,
    border: style.border,
    borderRadius: style.borderRadius
  };
}

function updateOverlayPosition(el) {
  if (!overlay) createOverlay();
  if (!el || !el.getBoundingClientRect) {
    if (overlay) overlay.style.display = 'none';
    return;
  }
  const rect = el.getBoundingClientRect();
  Object.assign(overlay.style, {
    display: 'block',
    top: (rect.top + window.scrollY) + 'px',
    left: (rect.left + window.scrollX) + 'px',
    width: rect.width + 'px',
    height: rect.height + 'px'
  });
}

// --- Features ---

// 1. Handshake
function sendHandshake() {
  sendMessage('BRIDGE_READY', {
    version: BRIDGE_VERSION,
    features: ['AUTO_HEIGHT', 'DOM_TREE', 'INSPECTOR', 'STYLE_EDITING', 'CONSOLE', 'NETWORK']
  });
}

// 2. Auto-Height
function sendHeight() {
  const body = document.body;
  const html = document.documentElement;
  const height = Math.max(
    body.scrollHeight, body.offsetHeight,
    html.clientHeight, html.scrollHeight, html.offsetHeight
  );
  sendMessage('RESIZE', { height });
}

// 3. DOM Tree
function getSerializedTree(root = document.body) {
  const serialize = (el) => {
    if (el.id === 'ardor-overlay' || el.tagName === 'SCRIPT' || el.tagName === 'STYLE') return null;
    const id = ensureArdorId(el);
    const node = {
      id: id,
      tagName: el.tagName.toLowerCase(),
      className: typeof el.className === 'string' ? el.className : '',
      children: []
    };
    for (const child of el.children) {
      const serializedChild = serialize(child);
      if (serializedChild) node.children.push(serializedChild);
    }
    return node;
  };
  return serialize(root);
}

function sendDOMTree() {
  sendMessage('DOM_TREE_UPDATE', getSerializedTree());
}

// 4. DevTools Capture
const originalConsole = { log: console.log, warn: console.warn, error: console.error, info: console.info };
function proxyConsole(method) {
  console[method] = function(...args) {
    originalConsole[method].apply(console, args);
    const safeArgs = args.map(arg => {
      try { return typeof arg === 'object' && arg !== null ? JSON.stringify(arg) : String(arg); }
      catch (e) { return '[Circular]'; }
    });
    sendMessage('CONSOLE_LOG', { level: method, timestamp: Date.now(), args: safeArgs });
  };
}

function setupConsoleProxy() {
  ['log', 'warn', 'error', 'info'].forEach(proxyConsole);
}

function restoreConsole() {
  ['log', 'warn', 'error', 'info'].forEach(method => {
    console[method] = originalConsole[method];
  });
}

function setupErrorHandlers() {
  window.addEventListener('error', e => sendMessage('CONSOLE_LOG', { level: 'error', timestamp: Date.now(), args: [`Uncaught: ${e.message}`, `@ ${e.filename}:${e.lineno}`] }));
  window.addEventListener('unhandledrejection', e => sendMessage('CONSOLE_LOG', { level: 'error', timestamp: Date.now(), args: [`Unhandled Rejection: ${e.reason}`] }));
}

const originalFetch = window.fetch;
function setupFetchProxy() {
  window.fetch = async function(...args) {
    const start = Date.now();
    const url = typeof args[0] === 'string' ? args[0] : args[0].url;
    const method = args[1]?.method || 'GET';
    try {
      const res = await originalFetch.apply(window, args);
      sendMessage('NETWORK_LOG', { type: 'fetch', url, method, status: res.status, duration: Date.now() - start });
      return res;
    } catch (err) {
      sendMessage('NETWORK_LOG', { type: 'fetch', url, method, status: 'failed', error: err.message, duration: Date.now() - start });
      throw err;
    }
  };
}

function restoreFetch() {
  window.fetch = originalFetch;
}

// --- Interaction Handlers ---

function handleMouseOver(e) {
  if (!inspectorEnabled) return;
  e.stopPropagation();
  const el = e.target;
  if (el === document.body || el === document.documentElement || el.id === 'ardor-overlay') return;
  updateOverlayPosition(el);
}

function handleClick(e) {
  if (!inspectorEnabled) return;
  const el = e.target;
  if (el === document.body || el === document.documentElement || el.id === 'ardor-overlay') return;

  e.preventDefault();
  e.stopPropagation();

  const id = ensureArdorId(el);
  const rect = el.getBoundingClientRect();
  const sourceFile = el.getAttribute('data-source-file') || 'Unknown';
  const lineNumber = el.getAttribute('data-source-line') || '0';

  updateOverlayPosition(el);

  sendMessage('ELEMENT_SELECTED', {
    id: id,
    tagName: el.tagName.toLowerCase(),
    className: typeof el.className === 'string' ? el.className : '',
    innerText: el.innerText ? el.innerText.slice(0, 50) : '',
    rect: { width: rect.width, height: rect.height },
    styles: getComputedStyles(el),
    source: { fileName: sourceFile, lineNumber: lineNumber }
  });

  // If standalone (no parent listener), log to console for demo
  if (window.self === window.top) {
    console.log('[Ardor Peek]', { tagName: el.tagName, sourceFile, lineNumber });
  }
}

function toggleInspector(enabled) {
  inspectorEnabled = enabled;
  createOverlay();

  if (enabled) {
    document.body.style.cursor = 'crosshair';
    document.addEventListener('mouseover', handleMouseOver, true);
    document.addEventListener('click', handleClick, true);
  } else {
    document.body.style.cursor = '';
    if (overlay) overlay.style.display = 'none';
    document.removeEventListener('mouseover', handleMouseOver, true);
    document.removeEventListener('click', handleClick, true);
  }

  // Notify Toolbar (if present in the same window)
  window.dispatchEvent(new CustomEvent('ardor-inspector-change', {
    detail: { enabled: enabled }
  }));

  console.log('[Ardor Bridge] Inspector:', enabled);
}

// --- Control Listener ---
function setupMessageListener() {
  window.addEventListener('message', (event) => {
    const { type, action, data } = event.data || {};
    // Fallback for newer protocol (just in case)
    const legacyType = type === 'ARDOR_BRIDGE_CONTROL' ? action : (event.data.type || event.data.event);

    if (type !== 'ARDOR_BRIDGE_CONTROL' && !event.data.action) return;

    // Normalize action
    const safeAction = action || legacyType;

    switch (safeAction) {
      case 'TOGGLE_INSPECTOR':
        toggleInspector(data ? data.enabled : event.data.enabled);
        break;

      case 'HIGHLIGHT_NODE':
        const targetId = data ? data.id : event.data.id;
        const target = document.querySelector(`[${ARDOR_ID_ATTR}="${targetId}"]`);
        if (target) {
          updateOverlayPosition(target);
          target.scrollIntoView({ behavior: 'smooth', block: 'center' });

          // Sync properties panel
          const id = ensureArdorId(target);
          const rect = target.getBoundingClientRect();
          const sourceFile = target.getAttribute('data-source-file') || 'Unknown';
          sendMessage('ELEMENT_SELECTED', {
            id: id,
            tagName: target.tagName.toLowerCase(),
            className: target.className,
            innerText: target.innerText ? target.innerText.slice(0, 50) : '',
            rect: { width: rect.width, height: rect.height },
            styles: getComputedStyles(target),
            source: { fileName: sourceFile }
          });
        }
        break;

      case 'UPDATE_STYLE':
        const styleData = data || event.data;
        const styleEl = document.querySelector(`[${ARDOR_ID_ATTR}="${styleData.id}"]`);
        if (styleEl) {
          styleEl.style[styleData.property] = styleData.value;
          updateOverlayPosition(styleEl);
        }
        break;

      case 'PING':
        sendHandshake();
        break;
    }
  });
}

// --- Initialization Function ---
export function init() {
  if (isInitialized) {
    console.warn('[Ardor Synapse] Already initialized');
    return;
  }

  console.log(`[Ardor Synapse] Initializing v${BRIDGE_VERSION}...`);

  // Setup observers
  resizeObserver = new ResizeObserver(sendHeight);
  resizeObserver.observe(document.body);

  mutationObserver = new MutationObserver(() => {
    sendDOMTree();
    sendHeight();
  });
  mutationObserver.observe(document.body, { childList: true, subtree: true, attributes: true });

  // Setup proxies
  setupConsoleProxy();
  setupErrorHandlers();
  setupFetchProxy();

  // Setup message listener
  setupMessageListener();

  // Setup keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && inspectorEnabled) {
      toggleInspector(false);
    }
  });

  // Initial handshake and height
  const initialize = () => {
    createOverlay();
    sendHandshake();
    sendHeight();
    sendDOMTree();
  };

  if (document.readyState === 'loading') {
    window.addEventListener('load', initialize);
  } else {
    initialize();
  }

  // Periodic updates
  handshakeInterval = setInterval(sendHandshake, 3000);
  heightInterval = setInterval(sendHeight, 1000);

  isInitialized = true;
  console.log('[Ardor Synapse] Initialized successfully');
}

// --- Cleanup Function ---
export function destroy() {
  if (!isInitialized) {
    console.warn('[Ardor Synapse] Not initialized');
    return;
  }

  // Clear intervals
  if (handshakeInterval) {
    clearInterval(handshakeInterval);
    handshakeInterval = null;
  }
  if (heightInterval) {
    clearInterval(heightInterval);
    heightInterval = null;
  }

  // Disconnect observers
  if (resizeObserver) {
    resizeObserver.disconnect();
    resizeObserver = null;
  }
  if (mutationObserver) {
    mutationObserver.disconnect();
    mutationObserver = null;
  }

  // Restore original functions
  restoreConsole();
  restoreFetch();

  // Remove overlay
  if (overlay && overlay.parentNode) {
    overlay.parentNode.removeChild(overlay);
    overlay = null;
  }

  // Disable inspector
  toggleInspector(false);

  // Reset state
  inspectorEnabled = false;
  nextId = 1;
  isInitialized = false;

  console.log('[Ardor Synapse] Destroyed');
}

// --- Public API ---
export const synapse = {
  init,
  destroy,
  toggleInspector,
  version: BRIDGE_VERSION,
  get isInitialized() {
    return isInitialized;
  }
};

// Export default
export default synapse;

// Also expose on window for backward compatibility (optional)
if (typeof window !== 'undefined') {
  window.__ARDOR__ = {
    toggleInspector,
    init,
    destroy,
    version: BRIDGE_VERSION
  };
}

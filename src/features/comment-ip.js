/**
 * Render comment & sub-reply IP locations from Bilibili's Lit Shadow DOM data (zero extra requests).
 */

const IP_ATTR = 'data-bili-ip';

/** Extract trimmed `reply_control.location` from a comment or reply renderer node. */
export function extractLocationText(renderer) {
  const d = renderer && (renderer.data || renderer.__data);
  const loc = d && d.reply_control && d.reply_control.location;
  return typeof loc === 'string' ? loc.trim() : '';
}

/** Insert or update a sibling `[data-bili-ip]` badge after `#pubdate` without touching Lit markers. */
export function renderIpOnRenderer(renderer) {
  const ar = renderer?.shadowRoot?.querySelector('bili-comment-action-buttons-renderer')?.shadowRoot;
  const pub = ar && ar.querySelector('#pubdate');
  if (!pub) return false;

  let badge = ar.querySelector(`[${IP_ATTR}]`);
  const loc = extractLocationText(renderer);
  if (!loc) {
    badge?.remove?.();
    return false;
  }
  if (!badge) {
    const doc = renderer.ownerDocument || (typeof document !== 'undefined' ? document : null);
    if (!doc?.createElement) return false;
    badge = doc.createElement('span');
    badge.setAttribute(IP_ATTR, '1');
    badge.style.cssText = 'font-size:13px;color:var(--text3,#9499A0);user-select:text';
    if (typeof pub.insertAdjacentElement === 'function') pub.insertAdjacentElement('afterend', badge);
    else if (pub.parentNode?.insertBefore) pub.parentNode.insertBefore(badge, pub.nextSibling || null);
    else return false;
  }
  if (badge.textContent !== loc) badge.textContent = loc;
  return true;
}

let active = false;
let scanTimer = null;
let hydrateTimer = null;
let activeDoc = null;
let observedRoots = new WeakSet();
const observers = [];

function observeRoot(root) {
  if (!active || !root || observedRoots.has(root) || typeof MutationObserver === 'undefined') return;
  observedRoots.add(root);
  try {
    const mo = new MutationObserver(scheduleScan);
    mo.observe(root, { childList: true, subtree: true });
    observers.push(mo);
  } catch {}
}

function walkRenderers(doc, onRenderer, onRoot) {
  if (!doc?.querySelectorAll) return;
  for (const bc of doc.querySelectorAll('bili-comments')) {
    const br = bc?.shadowRoot;
    if (!br) continue;
    onRoot && onRoot(br);
    for (const tr of br.querySelectorAll('bili-comment-thread-renderer')) {
      const tsr = tr?.shadowRoot;
      if (!tsr) continue;
      onRoot && onRoot(tsr);
      const cr = tsr.querySelector('bili-comment-renderer');
      if (cr) onRenderer(cr);
      const rsr = tsr.querySelector('bili-comment-replies-renderer')?.shadowRoot;
      if (rsr) {
        onRoot && onRoot(rsr);
        for (const rr of rsr.querySelectorAll('bili-comment-reply-renderer')) onRenderer(rr);
      }
    }
  }
}

function runScan(doc) {
  if (!active) return;
  walkRenderers(
    doc,
    (r) => {
      if (r.shadowRoot) observeRoot(r.shadowRoot);
      renderIpOnRenderer(r);
    },
    observeRoot
  );
}

function scheduleScan() {
  if (!active || scanTimer || typeof setTimeout !== 'function') return;
  scanTimer = setTimeout(() => {
    scanTimer = null;
    if (active && activeDoc) runScan(activeDoc);
  }, 120);
}

/** Enable or disable comment IP badges; tears down observers and badges when off. */
export function syncCommentIp(enabled, env) {
  const doc = (env && env.doc) || (typeof document !== 'undefined' ? document : null);
  active = !!enabled;
  if (scanTimer) {
    clearTimeout(scanTimer);
    scanTimer = null;
  }
  if (hydrateTimer) {
    clearTimeout(hydrateTimer);
    hydrateTimer = null;
  }
  if (!active) {
    for (const mo of observers) {
      try {
        mo.disconnect();
      } catch {}
    }
    observers.length = 0;
    observedRoots = new WeakSet();
    walkRenderers(doc, (r) => {
      r?.shadowRoot
        ?.querySelector('bili-comment-action-buttons-renderer')
        ?.shadowRoot?.querySelector(`[${IP_ATTR}]`)
        ?.remove?.();
    });
    activeDoc = null;
    return;
  }
  if (!doc) return;
  activeDoc = doc;
  if (doc.documentElement) observeRoot(doc.documentElement);
  runScan(doc);
  if (typeof setTimeout === 'function') {
    hydrateTimer = setTimeout(() => {
      hydrateTimer = null;
      if (active && activeDoc) runScan(activeDoc);
    }, 300);
  }
}

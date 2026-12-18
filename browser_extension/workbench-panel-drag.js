/* Shared pointer and positioning behavior for isolated-world workbench overlays. */
(() => {
  'use strict';
  const margin = 8;
  const dragThreshold = 5;
  const interactive = 'button,input,select,textarea,a,label,[contenteditable="true"],summary,[role="button"]';
  // Each shadow host is a stacking context. Raise the whole tool when the
  // user interacts with it, without reparenting forms or moving focus.
  let foremost;
  function raise(element) {
    const layer = element.getRootNode().host || element.closest('#wbPriceReviewFab') || element;
    if (foremost === layer) return;
    if (foremost) foremost.style.zIndex = '2147483644';
    layer.style.zIndex = '2147483647';
    foremost = layer;
  }

  const positions = ['left', 'top', 'right', 'bottom'];

  function clampPosition(left, top, width, height, viewportWidth, viewportHeight) {
    const within = (value, limit) => Math.min(Math.max(margin, limit), Math.max(margin, value));
    return {
      left: within(left, viewportWidth - width - margin),
      top: within(top, viewportHeight - height - margin),
    };
  }

  function bind(element, {handle = element, extraHandles = [], key, buttonHandle, onClick, onReset,
                          onPosition, legacyPosition, skin = 'window'} = {}) {
    const handles = [handle, ...extraHandles];
    const layer = element.getRootNode().host || element.closest('#wbPriceReviewFab') || element;
    if (layer !== foremost) layer.style.zIndex = '2147483644';
    globalThis.WorkbenchPanelTheme?.mount(element, handles, skin);
    element.addEventListener('pointerdown', () => raise(element), true);
    element.addEventListener('focusin', () => raise(element));
    // Only a deliberate interaction changes stacking order. Restoring saved
    // positions must not steal focus from a tool already in use.
    const storage = globalThis.chrome?.storage?.local;
    const dock = Object.fromEntries(positions.map(side => [side, element.style[side]]));
    let position, drag, clickTimer, suppressUntil = 0, lastDragAt = 0, interacted = false;
    const valid = value => Number.isFinite(value?.left) && Number.isFinite(value?.top);
    const getSize = () => ({width: element.offsetWidth, height: element.offsetHeight});
    const store = () => storage?.set({[key]: position}).catch(() => {});

    function place(left, top) {
      const {width, height} = getSize();
      if (width && height) {
        position = clampPosition(left, top, width, height, innerWidth, innerHeight);
      } else {
        // Restore after a collapsed or manager-hidden overlay becomes visible.
        position = {left, top};
        return;
      }
      Object.assign(element.style, {
        left: position.left + 'px', top: position.top + 'px', right: 'auto', bottom: 'auto',
      });
      onPosition?.();
    }

    function reclamp() {
      if (position) {
        place(position.left, position.top);
      } else {
        Object.assign(element.style, dock);
        const rect = element.getBoundingClientRect();
        if (rect.width && rect.height) {
          const safe = clampPosition(rect.left, rect.top, rect.width, rect.height, innerWidth, innerHeight);
          if (safe.left !== rect.left || safe.top !== rect.top) {
            Object.assign(element.style, {left: safe.left + 'px', top: safe.top + 'px', right: 'auto', bottom: 'auto'});
          }
        }
        onPosition?.();
      }
    }

    function fromControl(event) {
      const control = event.target.closest?.(interactive);
      return control && control !== buttonHandle && event.currentTarget.contains(control);
    }

    function attach(handle) {
      handle.style.cursor = 'grab';
      handle.style.userSelect = 'none';
      handle.style.touchAction = 'none';
      if (!handle.title) handle.title = '拖动调整位置 · 双击恢复默认位置';
      handle.addEventListener('pointerdown', event => {
        if (event.button !== 0 || event.isPrimary === false || drag || fromControl(event)) return;
        raise(element);
        interacted = true;
        const rect = element.getBoundingClientRect();
        drag = {id: event.pointerId, x: event.clientX, y: event.clientY, left: rect.left, top: rect.top, moved: false};
        try { handle.setPointerCapture(event.pointerId); } catch (_) { /* Pointer already released. */ }
        if (!buttonHandle?.contains(event.target)) event.preventDefault();
      });
      handle.addEventListener('pointermove', event => {
        if (drag?.id !== event.pointerId) return;
        const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
        if (!drag.moved && Math.hypot(dx, dy) < dragThreshold) return;
        clearTimeout(clickTimer);
        drag.moved = true;
        handle.dataset.wbDragging = 'true';
        handle.style.cursor = 'grabbing';
        place(drag.left + dx, drag.top + dy);
        event.preventDefault();
      });

      function finish(event) {
        if (drag?.id !== event.pointerId) return;
        const moved = drag.moved;
        drag = null;
        delete handle.dataset.wbDragging;
        handle.style.cursor = 'grab';
        if (handle.hasPointerCapture?.(event.pointerId)) handle.releasePointerCapture(event.pointerId);
        if (moved) {
          lastDragAt = Date.now();
          suppressUntil = lastDragAt + 250;
          store();
          event.preventDefault();
        }
      }
      for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) handle.addEventListener(type, finish);
      handle.addEventListener('click', event => {
        if (fromControl(event)) return;
        if (event.detail && Date.now() < suppressUntil) {
          suppressUntil = 0;
          event.preventDefault();
          event.stopImmediatePropagation();
          return;
        }
        if (!onClick || !buttonHandle?.contains(event.target)) return;
        clearTimeout(clickTimer);
        const afterDrag = lastDragAt && Date.now() - lastDragAt < 600;
        const detail = afterDrag && event.detail === 2 ? 1 : event.detail;
        if (detail === 0) onClick(event);
        else if (detail === 1) clickTimer = setTimeout(() => onClick(event), 280);
      }, true);
      handle.addEventListener('dblclick', event => {
        if (fromControl(event)) return;
        event.preventDefault();
        event.stopPropagation();
        if (Date.now() < suppressUntil || (lastDragAt && Date.now() - lastDragAt < 600)) return;
        clearTimeout(clickTimer);
        interacted = true;
        position = undefined;
        Object.assign(element.style, dock);
        storage?.remove(key).catch(() => {});
        onReset?.();
        reclamp();
      });
    }
    handles.forEach(attach);

    // The layout can change when a panel opens, changes size, or becomes visible.
    const observer = new ResizeObserver(reclamp);
    observer.observe(element);
    window.addEventListener('resize', reclamp);
    storage?.get(key).then(saved => {
      if (!interacted && valid(saved?.[key] ?? legacyPosition)) {
        const savedPosition = saved[key] ?? legacyPosition;
        place(savedPosition.left, savedPosition.top);
      }
    }).catch(() => {});
    function pin() {
      interacted = true;
      const rect = element.getBoundingClientRect();
      place(rect.left, rect.top);
    }
    return {reclamp, pin, raise: () => raise(element), get positioned() { return !!position; }};
  }

  const floatingCards = new WeakMap();
  function bindCard(anchor, card, handle, key, options = {}) {
    card.style.position = 'fixed';
    Object.assign(card.style, {left:'var(--wb-dock-left)', top:'var(--wb-dock-top)', right:'auto', bottom:'auto'});
    const align = () => alignCard(anchor, card, {...options, fixed:true});
    const controller = bind(card, {handle, key, onReset:align});
    floatingCards.set(card, controller);
    new ResizeObserver(align).observe(card);
    return controller;
  }

  function alignCard(anchor, card, {side = false, fixed = false} = {}) {
    const floating = floatingCards.get(card);
    if (floating?.positioned) {
      card.style.maxHeight = 'min(84vh, calc(100vh - 16px))';
      return;
    }
    if (floating) fixed = true;
    if (card.hidden || !anchor.offsetWidth) return;
    const rect = anchor.getBoundingClientRect();
    const width = card.offsetWidth;
    const gap = 8;
    const fitsLeft = rect.left - gap - margin >= width;
    const fitsRight = innerWidth - rect.right - gap - margin >= width;
    const aboveSpace = rect.top - gap - margin;
    const belowSpace = innerHeight - margin - gap - rect.bottom;
    const beside = side && (fitsLeft || fitsRight);
    const naturalHeight = card.scrollHeight + card.offsetHeight - card.clientHeight;
    const above = naturalHeight <= aboveSpace || aboveSpace > belowSpace;
    const heightLimit = beside ? innerHeight - margin * 2 : above ? aboveSpace : belowSpace;
    card.style.maxHeight = Math.max(24, heightLimit) + 'px';
    const height = card.offsetHeight;
    const left = beside ? (fitsLeft ? rect.left - gap - width : rect.right + gap)
      : innerWidth - rect.left - margin >= width ? rect.left : rect.right - width;
    const top = beside ? (rect.bottom - height >= margin ? rect.bottom - height : rect.top)
      : above ? rect.top - gap - height : rect.bottom + gap;
    const safe = clampPosition(left, top, width, height, innerWidth, innerHeight);
    if (fixed) {
      card.style.setProperty('--wb-dock-left', safe.left + 'px');
      card.style.setProperty('--wb-dock-top', safe.top + 'px');
    } else {
      Object.assign(card.style, {
        left: (safe.left - rect.left) + 'px', top: (safe.top - rect.top) + 'px', right: 'auto', bottom: 'auto',
      });
    }
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = {clampPosition};
  else globalThis.WorkbenchPanelDrag ??= {bind, bindCard, alignCard};
})();

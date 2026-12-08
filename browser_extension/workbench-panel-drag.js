/* Shared pointer and positioning behavior for isolated-world workbench overlays. */
(() => {
  'use strict';
  const margin = 8;
  const dragThreshold = 5;
  const interactive = 'button,input,select,textarea,a,label,[contenteditable="true"],summary,[role="button"]';
  const positions = ['left', 'top', 'right', 'bottom'];

  function clampPosition(left, top, width, height, viewportWidth, viewportHeight) {
    const within = (value, limit) => Math.min(Math.max(margin, limit), Math.max(margin, value));
    return {
      left: within(left, viewportWidth - width - margin),
      top: within(top, viewportHeight - height - margin),
    };
  }

  function bind(element, {handle = element, key, buttonHandle, onClick, onReset, onPosition, legacyPosition} = {}) {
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
      return control && control !== buttonHandle && handle.contains(control);
    }

    handle.style.cursor = 'grab';
    handle.style.touchAction = 'none';
    if (!handle.title) handle.title = '拖动调整位置 · 双击恢复默认位置';
    handle.addEventListener('pointerdown', event => {
      if (event.button !== 0 || drag || fromControl(event)) return;
      interacted = true;
      const rect = element.getBoundingClientRect();
      drag = {id: event.pointerId, x: event.clientX, y: event.clientY, left: rect.left, top: rect.top, moved: false};
      try { handle.setPointerCapture(event.pointerId); } catch (_) { /* Pointer already released. */ }
      if (event.target !== buttonHandle) event.preventDefault();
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
    return {reclamp, get positioned() { return !!position; }};
  }

  function alignCard(anchor, card, {side = false, fixed = false} = {}) {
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
  else globalThis.WorkbenchPanelDrag ??= {bind, alignCard};
})();

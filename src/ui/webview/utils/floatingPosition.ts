export interface ViewportSize {
    width: number;
    height: number;
}

export interface RectLike {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
}

export interface FloatingPositionOptions {
    preferTop?: boolean;
    align?: 'start' | 'end';
    isRtl?: boolean;
    padding?: number;
    gap?: number;
    minMaxHeight?: number;
    minMaxWidth?: number;
}

export interface FloatingPositionResult {
    left: number;
    top: number;
    maxWidth: number;
    maxHeight: number;
    flipped: boolean;
}

/**
 * Pure geometry helper that clamps a floating popover horizontally and
 * flips it vertically inside a viewport (works identically in DOM and Node tests).
 */
export function clampFloatingRect(
    viewport: ViewportSize,
    anchor: RectLike,
    panel: { width: number; height: number },
    options: FloatingPositionOptions = {}
): FloatingPositionResult {
    const pad = options.padding ?? 8;
    const gap = options.gap ?? 8;
    const preferTop = options.preferTop ?? false;
    const isRtl = options.isRtl ?? false;
    const align = options.align ?? 'start';
    const minMaxHeight = options.minMaxHeight ?? 120;
    const minMaxWidth = options.minMaxWidth ?? 160;

    const maxWidth = Math.max(minMaxWidth, Math.floor(viewport.width - pad * 2));
    const effectiveWidth = Math.min(Math.max(0, panel.width), maxWidth);

    const alignEnd = (align === 'end' && !isRtl) || (align === 'start' && isRtl);
    let left = alignEnd ? anchor.right - effectiveWidth : anchor.left;
    const maxLeft = Math.max(pad, viewport.width - effectiveWidth - pad);
    left = Math.max(pad, Math.min(left, maxLeft));

    const spaceAbove = Math.max(0, anchor.top - pad - gap);
    const spaceBelow = Math.max(0, viewport.height - anchor.bottom - pad - gap);

    let top: number;
    let maxHeight: number;
    let flipped = false;

    if (preferTop) {
        if (spaceAbove >= panel.height || spaceAbove >= spaceBelow) {
            maxHeight = Math.max(minMaxHeight, Math.floor(spaceAbove));
            const h = Math.min(panel.height, maxHeight);
            top = Math.max(pad, anchor.top - gap - h);
        } else {
            maxHeight = Math.max(minMaxHeight, Math.floor(spaceBelow));
            top = Math.min(Math.max(pad, anchor.bottom + gap), Math.max(pad, viewport.height - pad - minMaxHeight));
            flipped = true;
        }
    } else {
        if (spaceBelow >= panel.height || spaceBelow >= spaceAbove) {
            maxHeight = Math.max(minMaxHeight, Math.floor(spaceBelow));
            top = Math.max(pad, anchor.bottom + gap);
        } else {
            maxHeight = Math.max(minMaxHeight, Math.floor(spaceAbove));
            const h = Math.min(panel.height, maxHeight);
            top = Math.max(pad, anchor.top - gap - h);
            flipped = true;
        }
    }

    return {
        left: Math.round(left),
        top: Math.round(top),
        maxWidth,
        maxHeight,
        flipped
    };
}

/**
 * Applies `position: fixed` clamped coordinates to a floating menu element relative
 * to its anchor button and the current browser viewport.
 */
export function positionFloatingElement(
    panel: HTMLElement | null | undefined,
    anchor: HTMLElement | null | undefined,
    options: FloatingPositionOptions = {}
): FloatingPositionResult | null {
    if (!panel || !anchor || typeof window === 'undefined') return null;

    const pad = options.padding ?? 8;
    const viewport: ViewportSize = {
        width: window.innerWidth || document.documentElement.clientWidth || 360,
        height: window.innerHeight || document.documentElement.clientHeight || 600
    };

    const docDir = document.getElementById('app-container')?.getAttribute('dir') || document.documentElement.getAttribute('dir') || 'ltr';
    const isRtl = options.isRtl ?? docDir === 'rtl';

    panel.style.position = 'fixed';
    panel.style.insetInlineStart = 'auto';
    panel.style.insetInlineEnd = 'auto';
    panel.style.right = 'auto';
    panel.style.bottom = 'auto';
    panel.style.maxWidth = `${Math.max(160, Math.floor(viewport.width - pad * 2))}px`;

    const aRect = anchor.getBoundingClientRect();
    const pRect = panel.getBoundingClientRect();

    const pos = clampFloatingRect(
        viewport,
        {
            left: aRect.left,
            top: aRect.top,
            right: aRect.right,
            bottom: aRect.bottom,
            width: aRect.width,
            height: aRect.height
        },
        {
            width: pRect.width || 225,
            height: pRect.height || 200
        },
        { ...options, isRtl }
    );

    panel.style.left = `${pos.left}px`;
    panel.style.top = `${pos.top}px`;
    panel.style.maxWidth = `${pos.maxWidth}px`;
    panel.style.maxHeight = `${pos.maxHeight}px`;
    panel.style.overflowY = 'auto';
    return pos;
}

/**
 * Svelte action that mounts a floating menu directly onto `#app-container`
 * (or `document.body`) so ancestor `backdrop-filter` / `transform` / `overflow`
 * never traps its `position: fixed` containing block or clips it off-screen.
 */
export function portal(node: HTMLElement, targetSelector = '#app-container'): { destroy: () => void } {
    if (typeof document === 'undefined') {
        return { destroy: () => {} };
    }
    const target = (document.querySelector(targetSelector) as HTMLElement | null) || document.body;
    if (target && node.parentNode !== target) {
        target.appendChild(node);
    }
    return {
        destroy() {
            if (node.parentNode) {
                node.parentNode.removeChild(node);
            }
        }
    };
}

/**
 * Keeps a floating panel clamped across window resizes and anchor/container size changes.
 */
export function attachFloatingPositioner(
    panel: HTMLElement,
    anchor: HTMLElement,
    options: FloatingPositionOptions = {}
): () => void {
    const update = () => positionFloatingElement(panel, anchor, options);
    // Ensure panel lives outside any blurred/transformed containing block before measuring
    update();
    const raf1 = typeof requestAnimationFrame !== 'undefined' ? requestAnimationFrame(() => {
        update();
        if (typeof requestAnimationFrame !== 'undefined') requestAnimationFrame(update);
    }) : null;
    window.addEventListener('resize', update);

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
        ro = new ResizeObserver(update);
        ro.observe(anchor);
        ro.observe(panel);
        const app = document.getElementById('app-container');
        if (app) ro.observe(app);
    }

    return () => {
        if (raf1 !== null && typeof cancelAnimationFrame !== 'undefined') cancelAnimationFrame(raf1);
        window.removeEventListener('resize', update);
        if (ro) ro.disconnect();
    };
}

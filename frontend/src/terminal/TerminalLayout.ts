/** Terminal fitting with optional fixed logical dimensions. */

import type { Tab, TerminalGrid } from '@/types';

const MIN_AUTO_FONT_SIZE = 1;
const MAX_AUTO_FONT_SIZE = 48;
const FONT_SEARCH_STEPS = 10;
const MIN_FIXED_GRID_ZOOM = 1;
const MAX_FIXED_GRID_ZOOM = 4;
// A zoomed fixed grid re-rasterises text at a larger font instead of
// CSS-scaling the canvas, which keeps glyphs crisp. This caps that font so the
// WebGL glyph atlas stays a sane size at extreme zoom.
const MAX_ZOOM_FONT_SIZE = 160;
// Smallest font step the calibration below will take. Cell width and height are
// whole pixels, so finer steps mostly re-render the same grid.
const FONT_STEP = 0.1;
// Measured grow/shrink passes allowed while calibrating the base render. Each
// costs a resize and a reflow, and quantised cells mean one or two steps
// normally settle it, so this is a safety stop rather than a search budget.
const MAX_CALIBRATION_STEPS = 4;

function clearPresentationScale(tab: Tab): void {
    const element = tab.term.element;
    if (!element) return;
    element.style.width = '';
    element.style.height = '';
    element.style.transform = '';
    element.style.transformOrigin = '';
}

/** Clamp pan so scaled content never leaves empty space inside the container. */
function clampPan(tab: Tab, contentWidth: number, contentHeight: number): void {
    const minPanX = Math.min(0, tab.container.clientWidth - contentWidth);
    const minPanY = Math.min(0, tab.container.clientHeight - contentHeight);
    tab.fixedGridPanX = Math.max(minPanX, Math.min(0, tab.fixedGridPanX));
    tab.fixedGridPanY = Math.max(minPanY, Math.min(0, tab.fixedGridPanY));
}

// Zoom last announced per tab, so the notification below can stay quiet unless
// the zoom really moved. Kept outside Tab because nothing else needs it.
const announcedZoom = new WeakMap<Tab, number>();

function writeViewDataset(tab: Tab): void {
    tab.container.dataset.fixedGridZoom = tab.fixedGridZoom.toFixed(3);
    tab.container.dataset.fixedGridPanX = tab.fixedGridPanX.toFixed(1);
    tab.container.dataset.fixedGridPanY = tab.fixedGridPanY.toFixed(1);

    // Let the top bar's zoom readout follow pinch, Ctrl+wheel and double-tap,
    // not just the A+/A- buttons. Panning leaves the zoom alone, so a drag
    // does not fire this every frame.
    if (announcedZoom.get(tab) === tab.fixedGridZoom) return;
    announcedZoom.set(tab, tab.fixedGridZoom);
    if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('ptn:fixedviewchange'));
    }
}

/** Cache the last applied CSS scale and content size so panning can reuse them
 * without re-measuring or re-rasterising. */
function rememberRender(tab: Tab, scale: number, contentWidth: number, contentHeight: number): void {
    tab.fixedGridRenderScale = scale;
    tab.fixedGridContentWidth = contentWidth;
    tab.fixedGridContentHeight = contentHeight;
}

/**
 * Live preview transform used during an active pinch. Cheap: the font stays at
 * the base size and the whole element is CSS-scaled. Glyphs blur transiently
 * while the fingers move; commitFixedTerminalView re-rasterises on release.
 */
function applyPreviewScale(tab: Tab): void {
    const element = tab.term.element;
    if (!element) return;

    const baseScale = tab.fixedGridBaseScale;
    const zoom = tab.fixedGridZoom;
    const scale = baseScale * zoom;
    const contentWidth = tab.fixedGridBaseScreenWidth * zoom;
    const contentHeight = tab.fixedGridBaseScreenHeight * zoom;
    clampPan(tab, contentWidth, contentHeight);
    rememberRender(tab, scale, contentWidth, contentHeight);

    element.style.width = `${100 / baseScale}%`;
    element.style.height = `${100 / baseScale}%`;
    element.style.transformOrigin = 'top left';
    element.style.transform =
        `translate(${tab.fixedGridPanX}px, ${tab.fixedGridPanY}px) scale(${scale})`;
    writeViewDataset(tab);
}

/**
 * Crisp transform. The zoom is baked into the terminal font so the renderer
 * rasterises glyphs at the displayed resolution and no CSS scale is needed —
 * `term.element` gets only a translate for pan. This is what keeps xterm's
 * native mouse math correct in fixed-grid mode: xterm divides by its own
 * unscaled cell size, so any residual element scale makes a click or tap land
 * on the wrong cell (e.g. the wrong Zellij tab under mouse/DeX). Panning uses a
 * plain translate, which never degrades quality.
 *
 * At zoom 1 the calibrated base render is used as-is and no scale is applied at
 * all, so a windowed follower can never be clipped by `overflow: hidden`. A
 * residual scale survives only when zoom pushes the font past
 * MAX_ZOOM_FONT_SIZE, which is a touch-only path. Falls back to the CSS preview
 * if base metrics are not measured yet.
 */
function applyCrispScale(tab: Tab): void {
    const grid = tab.fixedGrid;
    const element = tab.term.element;
    const screen = element?.querySelector('.xterm-screen') as HTMLElement | null;
    if (!grid || !element || !screen || !tab.fixedGridBaseFontSize || !tab.fixedGridBaseScale) {
        applyPreviewScale(tab);
        return;
    }

    const zoom = tab.fixedGridZoom;

    // Re-rasterise at a font that bakes in the zoom. The base render is already
    // calibrated to fit the container (see calibrateBaseRender), so at zoom 1
    // this is a no-op and the render provably fits.
    const targetFont = Math.min(
        MAX_ZOOM_FONT_SIZE,
        Math.max(MIN_AUTO_FONT_SIZE, tab.fixedGridBaseFontSize * zoom),
    );
    const renderIsCurrent =
        tab.term.options.fontSize === targetFont
        && tab.term.cols === grid.cols
        && tab.term.rows === grid.rows;

    // Nothing about the raster changed, so re-apply the pan and stop. Reassigning
    // the font would rebuild the WebGL glyph atlas and reflow the whole grid —
    // a visible flash — and even measuring would force a synchronous layout.
    // This path is hot: the container's ResizeObserver re-fits on every keyboard
    // show/hide, compose toggle and viewport change, and so does every tab switch.
    if (renderIsCurrent && tab.fixedGridRenderScale > 0) {
        clampPan(tab, tab.fixedGridContentWidth, tab.fixedGridContentHeight);
        element.style.transformOrigin = 'top left';
        element.style.transform =
            `translate(${tab.fixedGridPanX}px, ${tab.fixedGridPanY}px)`
            + ` scale(${tab.fixedGridRenderScale})`;
        writeViewDataset(tab);
        return;
    }

    // Drop any live-preview transform first: getBoundingClientRect reports the
    // transformed box, so the screen must be measured at its natural size.
    element.style.transform = '';
    element.style.width = '';
    element.style.height = '';

    if (!renderIsCurrent) {
        tab.term.options.fontSize = targetFont;
        tab.term.resize(grid.cols, grid.rows);
    }

    const screenRect = screen.getBoundingClientRect();
    if (screenRect.width <= 0 || screenRect.height <= 0) {
        applyPreviewScale(tab);
        return;
    }

    // Whole-pixel cells mean the font rarely lands on exactly `zoom`× the base
    // render. Measure what we actually got and make up the difference in CSS so
    // the committed view matches the pinch preview the finger just released.
    // At zoom 1 the target IS the base render, so this collapses to 1 and the
    // element carries only a translate.
    const residualScale = zoom <= MIN_FIXED_GRID_ZOOM
        ? 1
        : Math.min(
            (tab.fixedGridBaseScreenWidth * zoom) / screenRect.width,
            (tab.fixedGridBaseScreenHeight * zoom) / screenRect.height,
        );
    const contentWidth = screenRect.width * residualScale;
    const contentHeight = screenRect.height * residualScale;
    clampPan(tab, contentWidth, contentHeight);
    rememberRender(tab, residualScale, contentWidth, contentHeight);

    element.style.width = '';
    element.style.height = '';
    element.style.transformOrigin = 'top left';
    element.style.transform =
        `translate(${tab.fixedGridPanX}px, ${tab.fixedGridPanY}px) scale(${residualScale})`;
    writeViewDataset(tab);
}

/** How much the rendered grid would have to be scaled to fill the container.
 * Below 1 it is overflowing and `overflow: hidden` is clipping it. */
function renderedFitScale(tab: Tab, screen: HTMLElement): number | null {
    const screenRect = screen.getBoundingClientRect();
    const availableWidth = tab.container.clientWidth;
    const availableHeight = tab.container.clientHeight;
    if (
        screenRect.width <= 0
        || screenRect.height <= 0
        || availableWidth <= 0
        || availableHeight <= 0
    ) {
        return null;
    }
    return Math.min(
        availableWidth / screenRect.width,
        availableHeight / screenRect.height,
    );
}

/**
 * Settle on the largest font whose *rendered* grid still fits the container,
 * and record that render as the zoom-1 baseline.
 *
 * The font search only consults `proposeDimensions`, which reasons about the
 * cell size xterm currently has. Cell width and height are whole pixels, so
 * asking for a fractionally larger font can jump the cell a whole pixel — at
 * these small sizes 5px to 6px is a 20% jump. The previous approach recorded
 * that slack as a CSS fill scale, but a residual scale on `term.element` breaks
 * xterm's cell hit-testing (it divides by the unscaled cell size, so a click
 * lands rows away from the glyph under the finger), and baking the fill scale
 * into the font instead overshot into the next cell size and silently clipped.
 *
 * So the correction goes through the font only, verified against the real
 * render: grow while the next step still fits, shrink while it does not. What
 * quantisation leaves over becomes letterboxing, which is visible and harmless,
 * rather than a clip, which loses content, or a CSS scale, which mis-targets
 * the mouse.
 */
function calibrateBaseRender(tab: Tab, grid: TerminalGrid, font: number): void {
    const element = tab.term.element;
    const screen = element?.querySelector('.xterm-screen') as HTMLElement | null;
    if (!element || !screen) return;

    const applyFont = (size: number): void => {
        tab.term.options.fontSize = size;
        tab.term.resize(grid.cols, grid.rows);
    };

    let applied = font;
    for (let step = 0; step < MAX_CALIBRATION_STEPS; step++) {
        const fitScale = renderedFitScale(tab, screen);
        if (fitScale === null) break;

        if (fitScale < 1) {
            // Overflowing: scale the font by the shortfall, but always move at
            // least one step so a near-miss cannot spin without progress.
            const next = Math.max(
                MIN_AUTO_FONT_SIZE,
                Math.min(applied - FONT_STEP, Math.floor(applied * fitScale * 10) / 10),
            );
            if (next >= applied) break;
            applied = next;
            applyFont(applied);
            continue;
        }

        // Fits. Try to claim the leftover space with a bigger font; keep it only
        // if the larger cells still fit, otherwise stay where we are.
        const candidate = Math.min(
            MAX_AUTO_FONT_SIZE,
            Math.max(applied + FONT_STEP, Math.floor(applied * fitScale * 10) / 10),
        );
        if (candidate <= applied) break;
        applyFont(candidate);
        const grownFit = renderedFitScale(tab, screen);
        if (grownFit !== null && grownFit >= 1) {
            applied = candidate;
            continue;
        }
        applyFont(applied);
        break;
    }

    const screenRect = screen.getBoundingClientRect();
    tab.fixedGridBaseFontSize = applied;
    // The calibrated render IS the zoom-1 presentation, so there is no residual
    // fill scale left to apply.
    tab.fixedGridBaseScale = 1;
    tab.fixedGridBaseScreenWidth = screenRect.width;
    tab.fixedGridBaseScreenHeight = screenRect.height;
}

function dimensionsFit(tab: Tab, grid: TerminalGrid, fontSize: number): boolean {
    tab.term.options.fontSize = fontSize;
    const proposed = tab.fitAddon.proposeDimensions();
    return Boolean(
        proposed
        && proposed.cols >= grid.cols
        && proposed.rows >= grid.rows,
    );
}

/**
 * Fit a terminal to its container.
 *
 * A Zellij-attached terminal keeps the native client's logical grid and only
 * changes browser-side font metrics. All other terminals use FitAddon as usual.
 */
export function fitTerminalToContainer(tab: Tab): void {
    const grid = tab.fixedGrid;
    clearPresentationScale(tab);
    if (!grid) {
        tab.fitAddon.fit();
        return;
    }

    // Hidden tabs have no measurable parent. Keep their logical grid now and
    // calculate the presentation size when the tab becomes visible.
    if (tab.container.style.display === 'none') {
        tab.term.resize(grid.cols, grid.rows);
        tab.fixedGridBaseFontSize = 0;
        tab.fixedGridFitSignature = '';
        return;
    }

    // Tab switches re-fit constantly. When neither the container nor the grid
    // changed since the last fit, skip the font binary search and its reflows
    // and just re-render crisply at the current zoom.
    const signature =
        `${tab.container.clientWidth}x${tab.container.clientHeight}`
        + `:${grid.cols}x${grid.rows}`;
    if (signature === tab.fixedGridFitSignature && tab.fixedGridBaseFontSize > 0) {
        applyCrispScale(tab);
        return;
    }

    let lower = MIN_AUTO_FONT_SIZE;
    let upper = MAX_AUTO_FONT_SIZE;
    let best = MIN_AUTO_FONT_SIZE;

    for (let step = 0; step < FONT_SEARCH_STEPS; step++) {
        const candidate = (lower + upper) / 2;
        if (dimensionsFit(tab, grid, candidate)) {
            best = candidate;
            lower = candidate;
        } else {
            upper = candidate;
        }
    }

    // Leave a small rounding margin so fractional device pixels do not clip
    // the final row or column on high-DPI phones and tablets.
    const baseFont = Math.max(MIN_AUTO_FONT_SIZE, Math.floor(best * 10) / 10 - FONT_STEP);
    tab.term.options.fontSize = baseFont;
    tab.term.resize(grid.cols, grid.rows);
    // proposeDimensions reasons about cell counts, not the rendered box. Settle
    // the font against the real render before it becomes the zoom-1 baseline.
    calibrateBaseRender(tab, grid, baseFont);
    tab.fixedGridFitSignature = signature;
    // Render crisply at the current (persisted) zoom.
    applyCrispScale(tab);
}

/** Activate or release browser-side presentation of a fixed terminal grid. */
export function setFixedTerminalGrid(tab: Tab, grid: TerminalGrid | null): void {
    if (grid) {
        if (!tab.fixedGrid) {
            tab.fontSizeBeforeFixedGrid = tab.term.options.fontSize ?? null;
            tab.cursorBlinkBeforeFixedGrid = tab.term.options.cursorBlink ?? null;
            tab.fixedGridBaseScale = 1;
            tab.fixedGridBaseScreenWidth = 0;
            tab.fixedGridBaseScreenHeight = 0;
            tab.fixedGridBaseFontSize = 0;
            tab.fixedGridFitSignature = '';
            tab.fixedGridZoom = 1;
            tab.fixedGridPanX = 0;
            tab.fixedGridPanY = 0;
        }
        tab.fixedGrid = grid;
        tab.term.options.cursorBlink = false;
        tab.container.dataset.fixedGridCols = String(grid.cols);
        tab.container.dataset.fixedGridRows = String(grid.rows);
    } else {
        tab.fixedGrid = null;
        delete tab.container.dataset.fixedGridCols;
        delete tab.container.dataset.fixedGridRows;
        delete tab.container.dataset.fixedGridZoom;
        delete tab.container.dataset.fixedGridPanX;
        delete tab.container.dataset.fixedGridPanY;
        tab.fixedGridBaseScale = 1;
        tab.fixedGridBaseScreenWidth = 0;
        tab.fixedGridBaseScreenHeight = 0;
        tab.fixedGridBaseFontSize = 0;
        tab.fixedGridFitSignature = '';
        tab.fixedGridZoom = 1;
        tab.fixedGridPanX = 0;
        tab.fixedGridPanY = 0;
        if (tab.fontSizeBeforeFixedGrid !== null) {
            tab.term.options.fontSize = tab.fontSizeBeforeFixedGrid;
        }
        if (tab.cursorBlinkBeforeFixedGrid !== null) {
            tab.term.options.cursorBlink = tab.cursorBlinkBeforeFixedGrid;
        }
        tab.fontSizeBeforeFixedGrid = null;
        tab.cursorBlinkBeforeFixedGrid = null;
    }

    // Let the top bar show/hide the view-mode toggle for the active tab.
    if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('ptn:fixedgridchange'));
    }
    requestAnimationFrame(() => fitTerminalToContainer(tab));
}

/**
 * Re-arm the cheap CSS preview at the start of a pinch. Restores the base font
 * so the live scale grows from a known size rather than the last committed
 * (already enlarged) render.
 */
export function beginFixedTerminalPinch(tab: Tab): void {
    if (!tab.fixedGrid || !tab.fixedGridBaseFontSize) return;
    if (tab.term.options.fontSize !== tab.fixedGridBaseFontSize) {
        tab.term.options.fontSize = tab.fixedGridBaseFontSize;
        tab.term.resize(tab.fixedGrid.cols, tab.fixedGrid.rows);
    }
    applyPreviewScale(tab);
}

/** Preview a browser-only zoom/pan during an active pinch (CSS scale, cheap). */
export function setFixedTerminalView(
    tab: Tab,
    zoom: number,
    panX: number,
    panY: number,
): void {
    if (!tab.fixedGrid) return;

    tab.fixedGridZoom = Math.max(MIN_FIXED_GRID_ZOOM, Math.min(MAX_FIXED_GRID_ZOOM, zoom));
    tab.fixedGridPanX = panX;
    tab.fixedGridPanY = panY;
    applyPreviewScale(tab);
}

/** Commit the current zoom/pan as a crisp, re-rasterised render (on release). */
export function commitFixedTerminalView(tab: Tab): void {
    if (!tab.fixedGrid) return;
    applyCrispScale(tab);
}

/**
 * Move the zoomed view (one-finger pan). Only the translate changes, so the
 * already-rasterised render stays crisp and this is cheap enough per frame.
 */
export function panFixedTerminalView(tab: Tab, panX: number, panY: number): void {
    const element = tab.term.element;
    if (!tab.fixedGrid || !tab.fixedGridRenderScale || !element) return;
    tab.fixedGridPanX = panX;
    tab.fixedGridPanY = panY;
    clampPan(tab, tab.fixedGridContentWidth, tab.fixedGridContentHeight);
    element.style.transformOrigin = 'top left';
    element.style.transform =
        `translate(${tab.fixedGridPanX}px, ${tab.fixedGridPanY}px) scale(${tab.fixedGridRenderScale})`;
    writeViewDataset(tab);
}

/**
 * Read what the gesture layer needs to anchor a zoom on the text cursor: the
 * current zoom/pan, the base (zoom-1) on-screen grid size, and the cursor's
 * fractional position within the grid.
 */
export function getFixedGridZoomContext(tab: Tab): {
    zoom: number;
    panX: number;
    panY: number;
    baseWidth: number;
    baseHeight: number;
    cursorFracX: number;
    cursorFracY: number;
} | null {
    const grid = tab.fixedGrid;
    if (!grid || !tab.fixedGridBaseScreenWidth || !tab.fixedGridBaseScreenHeight) return null;
    const cursorX = tab.term.buffer.active.cursorX;
    const cursorY = tab.term.buffer.active.cursorY;
    return {
        zoom: tab.fixedGridZoom,
        panX: tab.fixedGridPanX,
        panY: tab.fixedGridPanY,
        baseWidth: tab.fixedGridBaseScreenWidth,
        baseHeight: tab.fixedGridBaseScreenHeight,
        cursorFracX: Math.min(1, Math.max(0, (cursorX + 0.5) / grid.cols)),
        cursorFracY: Math.min(1, Math.max(0, (cursorY + 0.5) / grid.rows)),
    };
}

/**
 * Step a fixed grid's zoom by a multiplier and re-render it crisply.
 *
 * This is what the A+/A- buttons do on a Zellij-locked tab. Such a tab may not
 * change its logical grid — the grid is shared, so resizing it would resize
 * everyone else's terminal — which is why changing `fontSize` there is a no-op
 * that gets recalculated away by the next fit. Zooming the presentation is the
 * equivalent operation, and the same one pinch and Ctrl+wheel already perform.
 *
 * Anchored on the text cursor, like the pinch, so what is being typed stays put
 * instead of sliding off screen. Zoom 1 is the fitted view, so A- bottoms out
 * at exactly the whole grid rather than shrinking into unused space.
 *
 * Returns the zoom actually applied.
 */
export function stepFixedTerminalZoom(tab: Tab, factor: number): number {
    if (!tab.fixedGrid) return tab.fixedGridZoom;

    const previous = tab.fixedGridZoom;
    const next = Math.max(
        MIN_FIXED_GRID_ZOOM,
        Math.min(MAX_FIXED_GRID_ZOOM, previous * factor),
    );
    if (next === previous) return previous;

    // Keep the current pan and let clampPan bound it, which holds the top-left
    // of the grid in place as the content grows. A pinch anchors on the cursor
    // instead, but that is wrong for a button: the cursor usually sits near the
    // bottom, so zooming towards it scrolls Zellij's tab bar — row 0, and the
    // only thing showing which tab you are on — straight off the top of the
    // screen. Pressing A+ should not hide it.
    tab.fixedGridZoom = next;
    applyCrispScale(tab);
    return next;
}

/** Restore a fixed-grid terminal to its full fitted browser view. */
export function resetFixedTerminalView(tab: Tab): void {
    if (!tab.fixedGrid) return;
    tab.fixedGridZoom = 1;
    tab.fixedGridPanX = 0;
    tab.fixedGridPanY = 0;
    applyCrispScale(tab);
}

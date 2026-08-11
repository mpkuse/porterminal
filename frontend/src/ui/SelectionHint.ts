/**
 * Selection hint - tells the user why dragging did not select anything.
 *
 * Zellij (and any full-screen application) turns on mouse tracking, so xterm
 * forwards drags to it as mouse reports instead of building a selection. That
 * is correct — it is what lets Zellij resize panes and run its own copy mode —
 * but from the outside it looks like selection is simply broken, with nothing
 * on screen to suggest otherwise.
 *
 * xterm already supports holding Shift to force a selection through. This just
 * says so, once, at the moment the user first discovers the problem.
 *
 * Deliberately standalone: it needs none of GestureRecognizer's state, and that
 * module is intricate enough that adding to it would risk the gesture handling
 * for no benefit.
 */

import type { Terminal } from '@xterm/xterm';
import { hasSeenSelectionHint, markSelectionHintSeen } from '@/utils/storage';
import { showToast } from '@/utils/toast';

/** Pixels the pointer must travel before it counts as a drag rather than a click. */
const DRAG_THRESHOLD_PX = 12;

const HINT_MESSAGE = 'Zellij is using the mouse — hold Shift to select text';

export interface SelectionHint {
    /** Watch for swallowed drags on the terminal container. */
    attach(container: HTMLElement): void;
}

export function createSelectionHint(
    getActiveTerminal: () => Terminal | null,
): SelectionHint {
    let startX = 0;
    let startY = 0;
    let tracking = false;

    return {
        attach(container: HTMLElement): void {
            container.addEventListener('mousedown', (event: MouseEvent) => {
                // Only a plain left-drag. With Shift held the selection works,
                // which is the very thing being advertised.
                tracking = event.button === 0 && !event.shiftKey;
                startX = event.clientX;
                startY = event.clientY;
            });

            container.addEventListener('mouseup', (event: MouseEvent) => {
                if (!tracking) return;
                tracking = false;
                if (hasSeenSelectionHint()) return;

                const travelled = Math.hypot(event.clientX - startX, event.clientY - startY);
                if (travelled < DRAG_THRESHOLD_PX) return;

                const terminal = getActiveTerminal();
                if (!terminal) return;

                // Only when the application really did take the mouse and the
                // drag really did come up empty.
                if (terminal.modes.mouseTrackingMode === 'none') return;
                if (terminal.hasSelection()) return;

                markSelectionHintSeen();
                showToast(document.body, 'selection-hint-toast', HINT_MESSAGE);
            });
        },
    };
}

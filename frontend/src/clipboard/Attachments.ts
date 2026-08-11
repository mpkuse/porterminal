/**
 * Sending a pasted image to the machine the shell runs on.
 *
 * The clipboard belongs to the device running the browser, so an image on it is
 * not reachable by anything on the server — a terminal can carry text but not
 * bytes. The image is therefore chunked over the data-plane WebSocket, written
 * to a file there, and its path typed into the terminal. Tools that accept an
 * image by path, Claude Code and codex among them, then just work.
 *
 * The data plane is used rather than an HTTP endpoint because it is the channel
 * that actually requires the password; the /api routes do not.
 */

import type { Tab } from '@/types';

/** Raw bytes per chunk. Base64 inflates this by a third, and the server caps a
 * single chunk at 256 KB. */
const CHUNK_BYTES = 96 * 1024;

/** Matches the server's ceiling; checked here too so an oversized paste fails
 * immediately instead of after uploading megabytes. */
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

export interface AttachmentSender {
    /** Whether this paste carried an image. If so, it has been sent. */
    trySendImage(tab: Tab, clipboardData: DataTransfer | null): boolean;

    /** Send a file the user chose deliberately, from the system picker. */
    sendFile(tab: Tab, file: File): void;
}

/** The first image on the clipboard, if any. */
function findImage(clipboardData: DataTransfer | null): File | null {
    if (!clipboardData) return null;
    for (const item of Array.from(clipboardData.items ?? [])) {
        if (item.kind === 'file' && item.type.startsWith('image/')) {
            const file = item.getAsFile();
            if (file) return file;
        }
    }
    return null;
}

function toBase64(bytes: Uint8Array): string {
    // Chunked so a large image cannot blow the argument limit of String.fromCharCode.
    let binary = '';
    const step = 0x8000;
    for (let offset = 0; offset < bytes.length; offset += step) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + step));
    }
    return btoa(binary);
}

export function createAttachmentSender(callbacks: {
    send: (tab: Tab, message: Record<string, unknown>) => boolean;
    onTooLarge: (bytes: number) => void;
    onError: (message: string) => void;
}): AttachmentSender {
    let counter = 0;

    /**
     * @param named whether to tell the server the filename. A picked file keeps
     * its extension so whatever opens it knows what it is; a pasted image has no
     * meaningful name, and withholding it makes the server prove from the bytes
     * that the thing really is an image.
     */
    async function upload(tab: Tab, file: File, named: boolean): Promise<void> {
        if (file.size > MAX_IMAGE_BYTES) {
            callbacks.onTooLarge(file.size);
            return;
        }

        let bytes: Uint8Array;
        try {
            bytes = new Uint8Array(await file.arrayBuffer());
        } catch {
            callbacks.onError('could not read the pasted image');
            return;
        }

        const id = `${Date.now().toString(36)}-${(counter += 1)}`;
        const begin: Record<string, unknown> = { type: 'attach_begin', id, size: bytes.length };
        if (named && file.name) begin.name = file.name;
        if (!callbacks.send(tab, begin)) {
            callbacks.onError('not connected');
            return;
        }
        for (let offset = 0; offset < bytes.length; offset += CHUNK_BYTES) {
            const piece = toBase64(bytes.subarray(offset, offset + CHUNK_BYTES));
            // Give up quietly if the socket closes mid-upload; the server drops
            // the partial image when the connection goes.
            if (!callbacks.send(tab, { type: 'attach_chunk', id, data: piece })) return;
        }
        callbacks.send(tab, { type: 'attach_end', id });
    }

    return {
        trySendImage(tab: Tab, clipboardData: DataTransfer | null): boolean {
            const file = findImage(clipboardData);
            if (!file) return false;
            void upload(tab, file, false);
            return true;
        },

        sendFile(tab: Tab, file: File): void {
            void upload(tab, file, true);
        },
    };
}

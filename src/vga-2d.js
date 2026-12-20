/**
 * vga-2d — VID-07: 2D blitter, rectangle fill and line engine sharing the
 * VID-05 picture SRAM bus with scanout and CPU.
 *
 * Operations are queued one at a time. Each visible pixel access is a bus
 * request arbitrated by SramVGA/VgaBusArbiter: scanout keeps visible-pixel
 * cycles, CPU requests win blanking first, and the 2D engine gets the
 * remaining blanking cycles. busy is high from start until completion; done
 * latches on completion and clears when the next operation starts.
 *
 * Semantics:
 *   fill(x, y, width, height, color)
 *     Writes color to every pixel inside the visible 640x480 window;
 *     coordinates outside are clipped.
 *   blit(srcX, srcY, width, height, destX, destY)
 *     Copies the source rectangle to the destination. Source pixels are all
 *     read into a snapshot before any destination write, so overlapping
 *     copies match a memmove-style independent reference. Destinations
 *     outside the screen or whose source is outside the visible image are
 *     skipped.
 *   line(x0, y0, x1, y1, color)
 *     Standard integer Bresenham across all eight octants; pixels outside
 *     the visible window are clipped.
 *
 * All writes are confined to the visible image addresses; SRAM guard bytes
 * above width*height are never touched.
 *
 * @module
 */

const MAX_LINE_STEPS = 65536;

function requireInt(value, name) {
    if (!Number.isInteger(value)) throw new RangeError(`${name} must be an integer`);
}

function requireColor(color) {
    if (!Number.isInteger(color) || color < 0 || color > 0xff) {
        throw new RangeError('color must be an integer byte 0..255');
    }
}

function rasterLinePoints(x0, y0, x1, y1, width, height) {
    if (Math.abs(x1 - x0) + Math.abs(y1 - y0) > MAX_LINE_STEPS) {
        throw new RangeError(`line exceeds ${MAX_LINE_STEPS} steps`);
    }
    const dx = Math.abs(x1 - x0);
    const sx = x0 < x1 ? 1 : -1;
    const dy = -Math.abs(y1 - y0);
    const sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    let x = x0;
    let y = y0;
    const points = [];
    for (;;) {
        if (x >= 0 && x < width && y >= 0 && y < height) {
            points.push(y * width + x);
        }
        if (x === x1 && y === y1) break;
        const e2 = 2 * err;
        if (e2 >= dy) {
            err += dy;
            x += sx;
        }
        if (e2 <= dx) {
            err += dx;
            y += sy;
        }
    }
    return points;
}

export class Vga2DEngine {
    constructor({ vga } = {}) {
        if (!vga || typeof vga.attachEngine !== 'function' || !vga.sram) {
            throw new TypeError('Vga2DEngine requires an SramVGA-compatible vga');
        }
        this.vga = vga;
        this.width = vga.width;
        this.height = vga.height;
        vga.attachEngine(this);
        this.busy = false;
        this.done = false;
        this.completed = 0;
        this.operationId = 0;
        this.totalPixels = 0;
        this.pixelsWritten = 0;
        this.busCycles = 0;
        this.waitCycles = 0;
        this.lastResult = null;
        this._active = null;
        this._request = null;
    }

    _assertIdle() {
        if (this.busy) throw new Error('2D engine is busy');
    }

    _begin(op) {
        this.done = false;
        this.operationId++;
        this.pixelsWritten = 0;
        this.totalPixels = op.totalPixels;
        if (op.totalPixels === 0) {
            this._active = null;
            this._request = null;
            this.busy = false;
            this.done = true;
            this.completed++;
            this.lastResult = {
                id: this.operationId,
                kind: op.kind,
                pixels: 0,
                requestedPixels: op.requestedPixels,
                totalPixels: 0,
                busCycles: 0,
                waitCycles: 0,
                cycle: this.vga.arbiter ? this.vga.arbiter.cycle : null,
            };
            return this;
        }
        this._active = op;
        this._request = null;
        this.busy = true;
        return this;
    }

    _finish() {
        const op = this._active;
        this.busy = false;
        this.done = true;
        this.completed++;
        this.pixelsWritten = op.written;
        this.totalPixels = op.totalPixels;
        this.lastResult = {
            id: this.operationId,
            kind: op.kind,
            pixels: op.written,
            requestedPixels: op.requestedPixels,
            totalPixels: op.totalPixels,
            busCycles: op.busCycles,
            waitCycles: op.waitCycles,
            cycle: this.vga.arbiter ? this.vga.arbiter.cycle : null,
        };
        this._active = null;
        this._request = null;
    }

    startFill(x, y, width, height, color) {
        this._assertIdle();
        requireInt(x, 'x');
        requireInt(y, 'y');
        requireInt(width, 'width');
        requireInt(height, 'height');
        if (width < 1 || height < 1) throw new RangeError('fill width and height must be positive');
        requireColor(color);
        const x0 = Math.max(x, 0);
        const y0 = Math.max(y, 0);
        const x1 = Math.min(x + width, this.width);
        const y1 = Math.min(y + height, this.height);
        const visibleW = Math.max(0, x1 - x0);
        const visibleH = Math.max(0, y1 - y0);
        const totalPixels = visibleW * visibleH;
        return this._begin({
            kind: 'fill',
            x0, y0, x1, y1,
            cx: x0, cy: y0,
            color: color & 0xff,
            totalPixels,
            requestedPixels: width * height,
            written: 0,
            busCycles: 0,
            waitCycles: 0,
        });
    }

    startBlit(srcX, srcY, width, height, destX, destY) {
        this._assertIdle();
        requireInt(srcX, 'srcX');
        requireInt(srcY, 'srcY');
        requireInt(width, 'width');
        requireInt(height, 'height');
        requireInt(destX, 'destX');
        requireInt(destY, 'destY');
        if (width < 1 || height < 1) throw new RangeError('blit width and height must be positive');
        const srcAddrs = [];
        const dstAddrs = [];
        for (let ly = 0; ly < height; ly++) {
            const sy = srcY + ly;
            const dy = destY + ly;
            if (dy < 0 || dy >= this.height) continue;
            for (let lx = 0; lx < width; lx++) {
                const sx = srcX + lx;
                const dx = destX + lx;
                if (dx < 0 || dx >= this.width) continue;
                if (sx < 0 || sx >= this.width || sy < 0 || sy >= this.height) continue;
                srcAddrs.push(sy * this.width + sx);
                dstAddrs.push(dy * this.width + dx);
            }
        }
        const count = dstAddrs.length;
        return this._begin({
            kind: 'blit',
            srcAddrs,
            dstAddrs,
            snapshot: new Uint8Array(count),
            phase: 'read',
            index: 0,
            totalPixels: count,
            requestedPixels: width * height,
            written: 0,
            busCycles: 0,
            waitCycles: 0,
        });
    }

    startLine(x0, y0, x1, y1, color) {
        this._assertIdle();
        requireInt(x0, 'x0');
        requireInt(y0, 'y0');
        requireInt(x1, 'x1');
        requireInt(y1, 'y1');
        requireColor(color);
        const points = rasterLinePoints(x0, y0, x1, y1, this.width, this.height);
        return this._begin({
            kind: 'line',
            points,
            index: 0,
            color: color & 0xff,
            totalPixels: points.length,
            requestedPixels: Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) + 1,
            written: 0,
            busCycles: 0,
            waitCycles: 0,
        });
    }

    /** Current pending bus transaction, or null when idle/finished. */
    requestBus() {
        const op = this._active;
        if (!op) return null;
        if (this._request) return this._request;
        if (op.kind === 'fill') {
            this._request = {
                kind: 'fill',
                write: true,
                addr: op.cy * this.width + op.cx,
                data: op.color,
            };
        } else if (op.kind === 'line') {
            this._request = {
                kind: 'line',
                write: true,
                addr: op.points[op.index],
                data: op.color,
            };
        } else if (op.kind === 'blit') {
            if (op.phase === 'read') {
                this._request = {
                    kind: 'blit-read',
                    write: false,
                    addr: op.srcAddrs[op.index],
                };
            } else {
                this._request = {
                    kind: 'blit-write',
                    write: true,
                    addr: op.dstAddrs[op.index],
                    data: op.snapshot[op.index],
                };
            }
        }
        return this._request;
    }

    /** Complete the pending bus transaction after the arbiter granted it. */
    grant(request, access) {
        if (!this._active || request !== this._request) {
            throw new Error('2D engine grant does not match a pending request');
        }
        this._request = null;
        const op = this._active;
        op.busCycles++;
        this.busCycles++;
        if (op.kind === 'fill') {
            op.written++;
            this.pixelsWritten++;
            op.cx++;
            if (op.cx >= op.x1) {
                op.cx = op.x0;
                op.cy++;
            }
            if (op.cy >= op.y1) this._finish();
        } else if (op.kind === 'line') {
            op.index++;
            op.written++;
            this.pixelsWritten++;
            if (op.index >= op.points.length) this._finish();
        } else if (op.kind === 'blit') {
            if (op.phase === 'read') {
                op.snapshot[op.index] = access && access.readData !== null && access.readData !== undefined
                    ? access.readData & 0xff
                    : 0;
                op.index++;
                if (op.index >= op.srcAddrs.length) {
                    op.phase = 'write';
                    op.index = 0;
                }
            } else {
                op.index++;
                op.written++;
                this.pixelsWritten++;
                if (op.index >= op.dstAddrs.length) this._finish();
            }
        }
    }

    /** Called by SramVGA for each cycle an engine request was deferred. */
    noteWait() {
        this.waitCycles++;
        if (this._active) this._active.waitCycles++;
    }
}

export default Vga2DEngine;

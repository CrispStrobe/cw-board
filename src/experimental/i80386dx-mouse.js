const ACKNOWLEDGE = 0xfa, RESEND = 0xfe, TEST_PASSED = 0xaa;
const SET_RESOLUTION = 0xe8, SET_RATE = 0xf3;
const RATES = new Set([10, 20, 40, 60, 80, 100, 200]);
const LARGEST = 255;

/**
 * A PS/2 mouse with three buttons at the far end of its cable. In stream mode it makes a packet of
 * three bytes from the motion since the last one. The sample rate and resolution are kept and
 * reported, but motion arrives in counts and packets follow each other as fast as the cable allows.
 */
export class Wired386DXMouse {
    #queue = [];
    #streaming = false;
    #remote = false;
    #doubled = false;
    #rate = 100;
    #resolution = 2;
    #parameterOf = 0;
    #lastSent = 0;
    #dx = 0;
    #dy = 0;
    #buttons = 0;
    #reportedButtons = 0;

    reset() {
        this.#defaults();
        this.#queue = [];
        this.#parameterOf = this.#lastSent = this.#buttons = 0;
    }

    #defaults() {
        this.#streaming = this.#remote = this.#doubled = false;
        this.#rate = 100;
        this.#resolution = 2;
        this.#forgetMotion();
    }

    #forgetMotion() {
        this.#dx = this.#dy = 0;
        this.#reportedButtons = this.#buttons;
    }

    /** Counts to the right and up, and the buttons down as bits 0 left, 1 right and 2 middle. */
    move(dx, dy, buttons) {
        this.#buttons = buttons;
        if (!this.#streaming && !this.#remote) return this.#forgetMotion();
        this.#dx += dx;
        this.#dy += dy;
    }

    #packet() {
        const [dx, dy] = [this.#dx, this.#dy].map(count => Math.max(-LARGEST, Math.min(LARGEST, count)));
        this.#dx -= dx;
        this.#dy -= dy;
        this.#reportedButtons = this.#buttons;
        this.#queue.push((dy < 0 ? 0x20 : 0) | (dx < 0 ? 0x10 : 0) | 0x08 | this.#buttons, dx & 255, dy & 255);
    }

    get #moved() { return this.#dx !== 0 || this.#dy !== 0 || this.#buttons !== this.#reportedButtons; }

    /** Whether a byte waits for the cable. */
    get pending() { return this.#queue.length > 0 || (this.#streaming && !this.#remote && this.#moved); }

    send() {
        if (!this.#queue.length) this.#packet();
        this.#lastSent = this.#queue.shift();
        return this.#lastSent;
    }

    /** A byte from the controller. It ends a packet which has not gone out yet. */
    receive(value) {
        const setting = this.#parameterOf;
        this.#parameterOf = 0;
        this.#queue = [];
        if (setting) {
            const valid = setting === SET_RATE ? RATES.has(value) : value < 4;
            if (valid && setting === SET_RATE) this.#rate = value;
            else if (valid) this.#resolution = value;
            this.#queue.push(valid ? ACKNOWLEDGE : RESEND);
            return;
        }
        if (value === 0xfe) {
            this.#queue.push(this.#lastSent);
            return;
        }
        this.#queue.push(ACKNOWLEDGE);
        if (value === 0xff) {
            this.#defaults();
            this.#queue.push(TEST_PASSED, 0);
        } else if (value === 0xf6) this.#defaults();
        else if (value === 0xf4 || value === 0xf5) {
            this.#streaming = value === 0xf4;
            this.#forgetMotion();
        } else if (value === SET_RATE || value === SET_RESOLUTION) this.#parameterOf = value;
        else if (value === 0xf2) this.#queue.push(0);
        else if (value === 0xf0 || value === 0xea) {
            this.#remote = value === 0xf0;
            this.#forgetMotion();
        } else if (value === 0xeb) this.#packet();
        else if (value === 0xe9) this.#queue.push(this.#status, this.#resolution, this.#rate);
        else if (value === 0xe6 || value === 0xe7) this.#doubled = value === 0xe7;
        else this.#queue = [RESEND];
    }

    get #status() {
        const [left, right, middle] = [0, 1, 2].map(bit => (this.#buttons >> bit) & 1);
        return (this.#remote ? 0x40 : 0) | (this.#streaming ? 0x20 : 0) | (this.#doubled ? 0x10 : 0) | left << 2 | middle << 1 | right;
    }

    getState() {
        return {
            queue: [...this.#queue], streaming: this.#streaming, remote: this.#remote, doubled: this.#doubled, rate: this.#rate,
            resolution: this.#resolution, parameterOf: this.#parameterOf, lastSent: this.#lastSent, dx: this.#dx, dy: this.#dy,
            buttons: this.#buttons, reportedButtons: this.#reportedButtons
        };
    }

    setState(state) {
        this.#queue = [...state.queue];
        this.#streaming = state.streaming;
        this.#remote = state.remote;
        this.#doubled = state.doubled;
        this.#rate = state.rate;
        this.#resolution = state.resolution;
        this.#parameterOf = state.parameterOf;
        this.#lastSent = state.lastSent;
        this.#dx = state.dx;
        this.#dy = state.dy;
        this.#buttons = state.buttons;
        this.#reportedButtons = state.reportedButtons;
    }
}

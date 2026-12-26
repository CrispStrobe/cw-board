import {CircuitFault} from './digital-circuit.js';
import {Wired386DXMouse} from './i80386dx-mouse.js';
import {Wired386DXResetPort} from './i80386dx-reset-port.js';

const DATA_REGISTER = 0, COMMAND_REGISTER = 4;
const READ_COMMAND_BYTE = 0x20, WRITE_COMMAND_BYTE = 0x60, SELF_TEST = 0xaa, INTERFACE_TEST = 0xab,
    DISABLE = 0xad, ENABLE = 0xae, READ_OUTPUTS = 0xd0;
const DISABLE_MOUSE = 0xa7, ENABLE_MOUSE = 0xa8, MOUSE_TEST = 0xa9, WRITE_MOUSE = 0xd4;
const COMMANDS = new Set([READ_COMMAND_BYTE, WRITE_COMMAND_BYTE, SELF_TEST, INTERFACE_TEST, DISABLE, ENABLE]);
const MOUSE_COMMANDS = new Set([DISABLE_MOUSE, ENABLE_MOUSE, MOUSE_TEST, WRITE_MOUSE]);
// Bits of the command byte.
const INTERRUPT = 0x01, MOUSE_INTERRUPT = 0x02, SYSTEM = 0x04, DISABLED = 0x10, MOUSE_DISABLED = 0x20, TRANSLATE = 0x40;
const STATUS_FULL = 0x01, STATUS_COMMAND = 0x08, STATUS_UNLOCKED = 0x10, STATUS_MOUSE = 0x20;
// Where the byte in the output buffer came from.
const CONTROLLER = 0, KEYBOARD = 1, MOUSE = 2;
const ACKNOWLEDGE = 0xfa, RESEND = 0xfe, TEST_PASSED = 0xaa;
/** Eleven bits on the keyboard's cable, about 0.86 ms. */
export const KEYBOARD_BYTE_PHASES = 8192;
export const KEYBOARD_QUEUE_BYTES = 16;

/**
 * An AT keyboard and its controller at ports 60h and 64h. The keyboard sends one byte at a time
 * into the output buffer, which raises IRQ1 until port 60h is read. The controller's translation
 * is always on, so programs see scan codes of set 1, and `type` takes them. The buffer keeps its
 * byte until it is read, and the next one arrives a cable time later. With `mouse`, a PS/2 mouse
 * shares the buffer and has IRQ12.
 */
export class Wired386DXKeyboardPort extends Wired386DXResetPort {
    #mouse;
    #expectsMouseByte = false;
    #now = 0;
    #readyAt = Infinity;
    #commandByte = TRANSLATE;
    #expectsCommandByte = false;
    #lastWasCommand = false;
    #output = 0;
    #full = false;
    #source = CONTROLLER;
    #answers = [];
    // The keyboard's own state: replies go out ahead of typed keys.
    #replies = [];
    #keys = [];
    #scanning = true;
    #parameterOf = 0;
    #lastSent = 0;

    constructor({mouse = false, ...options} = {}) {
        super(options);
        this.#mouse = mouse ? new Wired386DXMouse() : null;
    }

    reset() {
        super.reset();
        this.#mouse?.reset();
        this.#source = CONTROLLER;
        this.#readyAt = Infinity;
        this.#commandByte = TRANSLATE;
        this.#expectsCommandByte = this.#expectsMouseByte = this.#lastWasCommand = this.#full = false;
        this.#output = this.#parameterOf = this.#lastSent = 0;
        this.#answers = [];
        this.#replies = [];
        this.#keys = [];
        this.#scanning = true;
    }

    matches(register) { return register === DATA_REGISTER || register === COMMAND_REGISTER; }

    validate(register, write, value) {
        if (!write) return;
        if (register === COMMAND_REGISTER) {
            if (this.#mouse && MOUSE_COMMANDS.has(value)) return;
            if (!COMMANDS.has(value) && value !== READ_OUTPUTS) super.validate(register, write, value);
        } else if (this.#expectsMouseByte) return;
        else if (this.expectsOutputs) super.validate(register, write, value);
        else if (this.#expectsCommandByte && !(value & TRANSLATE)) {
            throw new CircuitFault('UNSUPPORTED_KEYBOARD_COMMAND_BYTE', 'the keyboard controller always translates scan codes');
        }
    }

    peek(register) {
        if (register === COMMAND_REGISTER) {
            return (this.#full ? STATUS_FULL : 0) | (this.#commandByte & SYSTEM) |
                (this.#lastWasCommand ? STATUS_COMMAND : 0) | STATUS_UNLOCKED | (this.#full && this.#source === MOUSE ? STATUS_MOUSE : 0);
        }
        return this.#output;
    }

    read(register) {
        if (register !== DATA_REGISTER || !this.#full) return;
        this.#full = false;
        this.#fill();
    }

    write(register, value) {
        this.#lastWasCommand = register === COMMAND_REGISTER;
        if (register === COMMAND_REGISTER) this.#command(value);
        else if (this.#expectsMouseByte) {
            this.#expectsMouseByte = false;
            this.#commandByte &= ~MOUSE_DISABLED;
            this.#mouse.receive(value);
        } else if (this.expectsOutputs) super.write(register, value);
        else if (this.#expectsCommandByte) {
            this.#expectsCommandByte = false;
            this.#commandByte = value;
        } else {
            this.#commandByte &= ~DISABLED;
            this.#instruct(value);
        }
        this.#fill();
    }

    #command(value) {
        if (!MOUSE_COMMANDS.has(value)) super.write(COMMAND_REGISTER, value);
        this.#expectsMouseByte = value === WRITE_MOUSE;
        this.#expectsCommandByte = value === WRITE_COMMAND_BYTE;
        if (value === READ_COMMAND_BYTE) this.#answers.push(this.#commandByte);
        else if (value === READ_OUTPUTS) this.#answers.push(this.outputs);
        else if (value === SELF_TEST) this.#answers.push(0x55);
        else if (value === INTERFACE_TEST || value === MOUSE_TEST) this.#answers.push(0);
        else if (value === DISABLE_MOUSE) this.#commandByte |= MOUSE_DISABLED;
        else if (value === ENABLE_MOUSE) this.#commandByte &= ~MOUSE_DISABLED;
        else if (value === DISABLE) this.#commandByte |= DISABLED;
        else if (value === ENABLE) this.#commandByte &= ~DISABLED;
    }

    /** A byte for the keyboard itself. */
    #instruct(value) {
        if (this.#parameterOf && value < 0x80) {
            // Lights and the repeat rate, which only a person would notice.
            this.#parameterOf = 0;
            this.#replies.push(ACKNOWLEDGE);
            return;
        }
        this.#parameterOf = 0;
        if (value === 0xfe) {
            this.#replies.push(this.#lastSent);
            return;
        }
        if (value === 0xee) {
            this.#replies.push(value);
            return;
        }
        if (value === 0xed || value === 0xf3) this.#parameterOf = value;
        else if ([0xf4, 0xf5, 0xf6, 0xff].includes(value)) {
            this.#keys = [];
            this.#scanning = value !== 0xf5;
        } else if (value !== 0xf2) {
            this.#replies.push(RESEND);
            return;
        }
        this.#replies.push(ACKNOWLEDGE);
        if (value === 0xf2) this.#replies.push(0xab, 0x41);
        if (value === 0xff) this.#replies.push(TEST_PASSED);
    }

    get #keyboardSends() { return !(this.#commandByte & DISABLED) && this.#replies.length + this.#keys.length > 0; }

    get #mouseSends() { return !(this.#commandByte & MOUSE_DISABLED) && this.#mouse !== null && this.#mouse.pending; }

    /** Move on whatever may go into an empty buffer now. */
    #fill() {
        if (!this.#full && this.#answers.length) {
            this.#output = this.#answers.shift();
            this.#full = true;
            this.#source = CONTROLLER;
        }
        const sending = !this.#full && (this.#keyboardSends || this.#mouseSends);
        if (!sending) this.#readyAt = Infinity;
        else if (this.#readyAt === Infinity) this.#readyAt = this.#now + KEYBOARD_BYTE_PHASES;
    }

    /** Let the keyboard send up to this phase. */
    sync(phases) {
        this.#now = phases;
        if (this.#readyAt > phases) return;
        this.#readyAt = Infinity;
        if (this.#keyboardSends) {
            this.#output = this.#lastSent = (this.#replies.length ? this.#replies : this.#keys).shift();
            this.#source = KEYBOARD;
        } else {
            this.#output = this.#mouse.send();
            this.#source = MOUSE;
        }
        this.#full = true;
    }

    get wakeAt() { return this.#readyAt; }

    get interruptLevel() { return Number(this.#full && this.#source === KEYBOARD && (this.#commandByte & INTERRUPT) !== 0); }

    get mouseInterruptLevel() { return Number(this.#full && this.#source === MOUSE && (this.#commandByte & MOUSE_INTERRUPT) !== 0); }

    /** Whether every key has gone to the program. */
    get empty() { return !this.#keys.length && !(this.#full && this.#source === KEYBOARD); }

    /** The scan codes of one key, all or none; false while the keyboard has no room for them or is off. */
    type(codes, phases) {
        this.sync(phases);
        if (!this.#scanning || this.#keys.length + codes.length > KEYBOARD_QUEUE_BYTES) return false;
        this.#keys.push(...codes);
        this.#fill();
        return true;
    }

    moveMouse(dx, dy, buttons, phases) {
        this.sync(phases);
        this.#mouse.move(dx, dy, buttons);
        this.#fill();
    }

    getState() {
        return {...super.getState(), keyboard: {
            now: this.#now, readyAt: this.#readyAt, commandByte: this.#commandByte, expectsCommandByte: this.#expectsCommandByte,
            lastWasCommand: this.#lastWasCommand, output: this.#output, full: this.#full, source: this.#source,
            answers: [...this.#answers], replies: [...this.#replies], keys: [...this.#keys], scanning: this.#scanning,
            parameterOf: this.#parameterOf, lastSent: this.#lastSent,
            expectsMouseByte: this.#expectsMouseByte, mouse: this.#mouse?.getState() ?? null
        }};
    }

    setState({keyboard, ...outputs}) {
        super.setState(outputs);
        this.#now = keyboard.now;
        this.#readyAt = keyboard.readyAt;
        this.#commandByte = keyboard.commandByte;
        this.#expectsCommandByte = keyboard.expectsCommandByte;
        this.#lastWasCommand = keyboard.lastWasCommand;
        this.#output = keyboard.output;
        this.#full = keyboard.full;
        this.#source = keyboard.source;
        this.#expectsMouseByte = keyboard.expectsMouseByte;
        this.#mouse?.setState(keyboard.mouse);
        this.#answers = [...keyboard.answers];
        this.#replies = [...keyboard.replies];
        this.#keys = [...keyboard.keys];
        this.#scanning = keyboard.scanning;
        this.#parameterOf = keyboard.parameterOf;
        this.#lastSent = keyboard.lastSent;
    }
}

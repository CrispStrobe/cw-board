import {CircuitFault} from './digital-circuit.js';
import {Wired386DXMouse} from './i80386dx-mouse.js';
import {Wired386DXResetPort} from './i80386dx-reset-port.js';

const DATA_REGISTER = 0, COMMAND_REGISTER = 4;
// The first of 32 commands each, for the controller's RAM. Its byte 0 is the command byte.
const READ_RAM = 0x20, WRITE_RAM = 0x60;
const SELF_TEST = 0xaa, INTERFACE_TEST = 0xab, DISABLE = 0xad, ENABLE = 0xae, READ_INPUTS = 0xc0, READ_OUTPUTS = 0xd0,
    SEND_AS_KEYBOARD = 0xd2, READ_TEST_INPUTS = 0xe0, PULSE = 0xf0, PULSE_RESET = 0xfe, PULSE_NOTHING = 0xff;
const DISABLE_MOUSE = 0xa7, ENABLE_MOUSE = 0xa8, MOUSE_TEST = 0xa9, SEND_AS_MOUSE = 0xd3, WRITE_MOUSE = 0xd4;
// Not locked, no manufacturing jumper and a color display.
const INPUTS = 0xb0;
// The clock and data lines of a keyboard which is not sending.
const TEST_INPUTS = 0x03;
// Bits of the command byte.
const INTERRUPT = 0x01, MOUSE_INTERRUPT = 0x02, SYSTEM = 0x04, DISABLED = 0x10, MOUSE_DISABLED = 0x20, TRANSLATE = 0x40;
const STATUS_FULL = 0x01, STATUS_COMMAND = 0x08, STATUS_UNLOCKED = 0x10, STATUS_MOUSE = 0x20;
// Where the byte in the output buffer came from.
const CONTROLLER = 0, KEYBOARD = 1, MOUSE = 2;
const SELECT_SET = 0xf0;
const ACKNOWLEDGE = 0xfa, RESEND = 0xfe, TEST_PASSED = 0xaa;
/** Eleven bits on the keyboard's cable, about 0.86 ms. */
export const KEYBOARD_BYTE_PHASES = 8192;
export const KEYBOARD_QUEUE_BYTES = 16;

/**
 * An AT keyboard and its controller at ports 60h and 64h. The keyboard sends one byte at a time
 * into the output buffer, which raises IRQ1 until port 60h is read. The controller's translation
 * is always on, so programs see scan codes of set 1, and `type` takes them. The buffer keeps its
 * byte until it is read, and the next one arrives a cable time later. With `mouse`, a PS/2 mouse
 * shares the buffer and has IRQ12. A command which this controller does not have does nothing.
 */
export class Wired386DXKeyboardPort extends Wired386DXResetPort {
    #mouse;
    #expectsMouseByte = false;
    #now = 0;
    #readyAt = Infinity;
    #commandByte = TRANSLATE;
    #expectsCommandByte = false;
    // Another byte of the controller's RAM which port 60h writes next, or 0.
    #expectsRAM = 0;
    #ram = new Uint8Array(0x20);
    // The source which the next byte at port 60h pretends to have, or 0.
    #expectsEcho = 0;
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
        this.#output = this.#parameterOf = this.#lastSent = this.#expectsRAM = this.#expectsEcho = 0;
        this.#ram.fill(0);
        this.#answers = [];
        this.#replies = [];
        this.#keys = [];
        this.#scanning = true;
    }

    matches(register) { return register === DATA_REGISTER || register === COMMAND_REGISTER; }

    validate(register, write, value) {
        if (!write || register === COMMAND_REGISTER || this.#expectsMouseByte) return;
        if (this.expectsOutputs) super.validate(register, write, value);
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

    readsQuietly(register) { return register === COMMAND_REGISTER || !this.#full; }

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
        } else if (this.#expectsRAM) {
            this.#ram[this.#expectsRAM] = value;
            this.#expectsRAM = 0;
        } else if (this.#expectsEcho) {
            this.#output = value;
            this.#full = true;
            this.#source = this.#expectsEcho;
            this.#expectsEcho = 0;
        } else {
            this.#commandByte &= ~DISABLED;
            this.#instruct(value);
        }
        this.#fill();
    }

    #command(value) {
        // A low bit pulses its line, and of these lines only RESET notices.
        super.write(COMMAND_REGISTER, value < PULSE ? value : value & 1 ? PULSE_NOTHING : PULSE_RESET);
        const ram = value & 0x1f, mouse = this.#mouse !== null;
        this.#expectsMouseByte = mouse && value === WRITE_MOUSE;
        this.#expectsCommandByte = value === WRITE_RAM;
        this.#expectsRAM = value - ram === WRITE_RAM ? ram : 0;
        this.#expectsEcho = value === SEND_AS_KEYBOARD ? KEYBOARD : mouse && value === SEND_AS_MOUSE ? MOUSE : 0;
        if (value - ram === READ_RAM) this.#answers.push(ram ? this.#ram[ram] : this.#commandByte);
        else if (value === READ_INPUTS) this.#answers.push(INPUTS);
        else if (value === READ_TEST_INPUTS) this.#answers.push(TEST_INPUTS);
        else if (value === READ_OUTPUTS) this.#answers.push(this.outputs);
        else if (value === SELF_TEST) this.#answers.push(0x55);
        else if (value === INTERFACE_TEST || (mouse && value === MOUSE_TEST)) this.#answers.push(0);
        else if (mouse && value === DISABLE_MOUSE) this.#commandByte |= MOUSE_DISABLED;
        else if (mouse && value === ENABLE_MOUSE) this.#commandByte &= ~MOUSE_DISABLED;
        else if (value === DISABLE) this.#commandByte |= DISABLED;
        else if (value === ENABLE) this.#commandByte &= ~DISABLED;
    }

    /** A byte for the keyboard itself. */
    #instruct(value) {
        if (this.#parameterOf === SELECT_SET && value < 0x80) {
            // The keyboard only has set 2, whose number the controller translates as well.
            this.#parameterOf = 0;
            this.#replies.push(value === 0 || value === 2 ? ACKNOWLEDGE : RESEND);
            if (value === 0) this.#replies.push(0x41);
            return;
        }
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
        if (value === 0xed || value === 0xf3 || value === SELECT_SET) this.#parameterOf = value;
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
            expectsRAM: this.#expectsRAM, ram: [...this.#ram], expectsEcho: this.#expectsEcho,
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
        this.#expectsRAM = keyboard.expectsRAM ?? 0;
        this.#ram.set(keyboard.ram ?? new Uint8Array(0x20));
        this.#expectsEcho = keyboard.expectsEcho ?? 0;
    }
}

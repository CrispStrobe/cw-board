/* Phase sequencer for the owned non-pipelined 386DX bus model.
 * Pin resolution is the caller's responsibility. The batch API consumes
 * resolved inputs, including the sampled data word, in physical phase order.
 */
#include <stdint.h>

enum { RESET_REQUIRED, RESET, IDLE, HOLD, T1, T2, INTA_GAP, FAULT };
enum { CODE_READ = 1, MEM_READ, MEM_WRITE, IO_READ, IO_WRITE, INTA };
enum { OK, COMPLETE, CLOCK_ORDER, NEED_RESET, BUS_SIZE, INVALID_CYCLE, BUS_UNAVAILABLE };
enum { NEED_HOLD = 1, NEED_READY = 2, NEED_SIZE = 4, NEED_DATA = 8, NEED_VECTOR = 16 };
enum { ADDR_DRIVEN = 1, DATA_DRIVEN = 2 };
enum { ADS = 1 << 4, WRITE = 1 << 5, MEMORY = 1 << 6, OPERAND = 1 << 7,
       LOCK = 1 << 8, HLDA = 1 << 9 };

typedef struct {
    uint32_t kind, address, width, lane, write, word, waits, second, lower, control, data;
} Cycle;

static struct {
    uint32_t state, phase, open, held_data, has_held_data, beat, gap, locked, use_hold;
    Cycle cycle;
} bus;

enum { BATCH_CAPACITY = 1024, ROW_WORDS = 12 };
/* First four words are inputs (reset, hold, READY/BS16, data or vector).
 * Remaining words report output flags/address/data/control/Z and completion.
 */
static uint32_t rows[BATCH_CAPACITY][ROW_WORDS];
static uint32_t drives[5];
static uint32_t receipt[6];

uint32_t dx_bus_version(void) { return 1; }
uint32_t dx_bus_state_ptr(void) { return (uint32_t)(uintptr_t)&bus; }
uint32_t dx_bus_state_bytes(void) { return sizeof bus; }
uint32_t dx_bus_rows_ptr(void) { return (uint32_t)(uintptr_t)rows; }
uint32_t dx_bus_drives_ptr(void) { return (uint32_t)(uintptr_t)drives; }
uint32_t dx_bus_receipt_ptr(void) { return (uint32_t)(uintptr_t)receipt; }

static void reset_bus(uint32_t state) {
    bus.state = state;
    bus.phase = 1;
    bus.open = 0;
    bus.has_held_data = 0;
    bus.beat = 0;
    bus.gap = 0;
    bus.locked = 0;
    bus.cycle.kind = 0;
}

void dx_bus_initialize(uint32_t hold) {
    reset_bus(RESET_REQUIRED);
    bus.use_hold = !!hold;
}

void dx_bus_fault(void) { reset_bus(FAULT); }

uint32_t dx_bus_available(void) {
    return bus.state == IDLE && bus.phase == 1 && !bus.open;
}

uint32_t dx_bus_locked(void) { return bus.locked; }

uint32_t dx_bus_unlock(void) {
    if (!dx_bus_available()) return BUS_UNAVAILABLE;
    bus.locked = 0;
    return OK;
}

static uint32_t mirror_upper(uint32_t word) {
    return (word & 0xffff0000u) | (word >> 16);
}

static uint32_t width_mask(uint32_t width) {
    return width == 4 ? UINT32_MAX : (1u << (width * 8)) - 1;
}

static void start_cycle(uint32_t kind, uint32_t address, uint32_t width, uint32_t value) {
    uint32_t lane = address & 3;
    uint32_t write = kind == MEM_WRITE || kind == IO_WRITE;
    uint32_t word = value << (lane * 8);
    bus.cycle = (Cycle){
        .kind = kind, .address = address, .width = width, .lane = lane,
        .write = write, .word = word,
        .control = (15u ^ (((1u << width) - 1) << lane)) |
            (write ? WRITE : 0) | (kind <= MEM_WRITE ? MEMORY : 0) |
            (kind != CODE_READ && kind != INTA ? OPERAND : 0),
        .data = lane >= 2 ? mirror_upper(word) : word
    };
    bus.state = T1;
}

static void start_inta(uint32_t beat) {
    bus.beat = beat;
    start_cycle(INTA, beat == 1 ? 4 : 0, 1, 0);
}

uint32_t dx_bus_submit(uint32_t kind, uint32_t address, uint32_t width, uint32_t value, uint32_t locked) {
    if (!dx_bus_available()) return BUS_UNAVAILABLE;
    if (kind == INTA) {
        if (bus.locked) return BUS_UNAVAILABLE;
        start_inta(1);
        return OK;
    }
    const uint32_t write = kind == MEM_WRITE || kind == IO_WRITE;
    if (kind < CODE_READ || kind > IO_WRITE || width < 1 || width > 4 - (address & 3) ||
        (kind >= IO_READ && address > 0xffff) ||
        ((locked || bus.locked) && kind != MEM_READ && kind != MEM_WRITE) ||
        (write && value > width_mask(width))) return INVALID_CYCLE;
    if (locked) bus.locked = 1;
    start_cycle(kind, address, width, value);
    return OK;
}

uint32_t dx_bus_begin_inputs(uint32_t reset) {
    if (reset || bus.open || !bus.use_hold || bus.locked || bus.phase != 1) return 0;
    return bus.state == RESET || bus.state == IDLE || bus.state == HOLD ? NEED_HOLD : 0;
}

uint32_t dx_bus_begin(uint32_t reset, uint32_t hold) {
    if (bus.open) return CLOCK_ORDER;
    if (reset) reset_bus(RESET);
    if (bus.state == RESET_REQUIRED || bus.state == FAULT) return NEED_RESET;
    if (bus.state == RESET && !reset) bus.state = IDLE;
    if (dx_bus_begin_inputs(reset)) bus.state = hold ? HOLD : IDLE;
    bus.open = 1;
    const uint32_t held = bus.state == HOLD;
    const uint32_t carries_previous = bus.phase == 1 && bus.state != T2;
    const uint32_t active = !!bus.cycle.kind;
    const uint32_t data = !held && (carries_previous ? bus.has_held_data : active && bus.cycle.write);
    drives[0] = (!held && active ? ADDR_DRIVEN : 0) | (data ? DATA_DRIVEN : 0);
    drives[1] = bus.cycle.address >> 2;
    drives[2] = carries_previous ? bus.held_data : bus.cycle.data;
    drives[3] = held ? HLDA : (active ? bus.cycle.control : 15) |
        (bus.state == T1 ? 0 : ADS) | (!bus.locked && !bus.beat ? LOCK : 0);
    drives[4] = held ? HLDA - 1 : 0;
    return OK;
}

/* Return the inputs sampled on this closing phase. A stalled or locked
 * cycle does not sample the data bus on the way to READY#.
 */
uint32_t dx_bus_end_inputs(uint32_t reset, uint32_t ready) {
    if (reset || !bus.open || bus.phase != 2 || bus.state != T2) return 0;
    if (ready) return NEED_READY;
    if (bus.beat) return NEED_READY | (bus.beat == 2 ? NEED_VECTOR : 0);
    return NEED_READY | NEED_SIZE | (bus.cycle.write ? 0 : NEED_DATA);
}

uint32_t dx_bus_phase_open(void) { return bus.open; }
uint32_t dx_bus_second_beat(void) { return bus.cycle.second; }

uint32_t dx_bus_end(uint32_t reset, uint32_t ready, uint32_t narrow, uint32_t data) {
    if (!bus.open) return CLOCK_ORDER;
    bus.open = 0;
    if (reset) { reset_bus(RESET); return OK; }
    if (bus.phase == 1) {
        bus.phase = 2;
        bus.has_held_data = 0;
        return OK;
    }
    bus.phase = 1;
    if (bus.state == T1) { bus.state = T2; return OK; }
    if (bus.state == INTA_GAP) {
        if (--bus.gap == 0) start_inta(2);
        return OK;
    }
    if (bus.state != T2) return OK;

    Cycle *cycle = &bus.cycle;
    if (ready) { cycle->waits++; return OK; }
    if (cycle->second && !narrow && !bus.beat) {
        dx_bus_fault();
        return BUS_SIZE;
    }
    if (!bus.beat) {
        if (cycle->write) {
            bus.held_data = cycle->data;
            bus.has_held_data = 1;
        }
        if (narrow && !cycle->second && cycle->lane < 2 && cycle->lane + cycle->width > 2) {
            cycle->second = 1;
            cycle->lower = data & 0xffff;
            cycle->control |= 3;
            if (cycle->write) cycle->data = mirror_upper(cycle->word);
            bus.state = T1;
            return OK;
        }
        if (narrow && (cycle->second || cycle->lane >= 2)) data = cycle->lower | (data << 16);
        data = (data >> (8 * cycle->lane)) & width_mask(cycle->width);
    }
    receipt[0] = cycle->kind;
    receipt[1] = cycle->address;
    receipt[2] = cycle->width;
    receipt[3] = cycle->waits;
    receipt[4] = bus.beat;
    receipt[5] = data;
    cycle->kind = 0;
    if (bus.beat == 1) {
        bus.state = INTA_GAP;
        bus.gap = 4;
    } else {
        bus.beat = 0;
        bus.state = IDLE;
    }
    return COMPLETE;
}

/* Execute at most one transaction across a pre-resolved pin tape. Stops
 * at the first receipt or fault. A live board can drive the same calls
 * from a native resolver instead of materializing a tape.
 */
uint32_t dx_bus_run(uint32_t count) {
    if (count > BATCH_CAPACITY) return UINT32_MAX;
    for (uint32_t i = 0; i < count; i++) {
        uint32_t *row = rows[i];
        uint32_t result = dx_bus_begin(row[0], row[1]);
        if (result == OK) {
            for (uint32_t j = 0; j < 5; j++) row[j + 4] = drives[j];
            result = dx_bus_end(row[0], row[2] & 1, row[2] & 2, row[3]);
        }
        row[9] = result;
        if (result != OK) return i + 1;
    }
    return count;
}

/* The wired COM1 model uses instantaneous TX, matching NS16C550. */
#include <stdint.h>

enum { RX_COUNT = 0, DIVISOR = 1, IER, LCR, MCR, FCR, SCR, OVERRUN, THRE, IRQ, RX_START, STATE_WORDS = RX_START + 16 };
static uint32_t uart[STATE_WORDS];

uint32_t dx_uart_version(void) { return 1; }
uint32_t dx_uart_state_ptr(void) { return (uint32_t)(uintptr_t)uart; }
void dx_uart_reset(void) {
    for (unsigned i = 0; i < STATE_WORDS; i++) uart[i] = 0;
}

static uint32_t pending(void) {
    static const uint32_t trigger[] = {1, 4, 8, 14};
    uint32_t threshold = (uart[FCR] & 1) ? trigger[uart[FCR] >> 6] : 1;
    if ((uart[IER] & 4) && uart[OVERRUN]) return 6;
    if ((uart[IER] & 1) && uart[RX_COUNT] >= threshold) return 4;
    if ((uart[IER] & 2) && uart[THRE]) return 2;
    return 1;
}

static void sync_irq(void) { uart[IRQ] = pending() != 1; }

void dx_uart_rx(uint32_t value) {
    value &= 255;
    if (uart[FCR] & 1) {
        if (uart[RX_COUNT] >= 16) uart[OVERRUN] = 1;
        else uart[RX_START + uart[RX_COUNT]++] = value;
    } else {
        if (uart[RX_COUNT]) uart[OVERRUN] = 1;
        uart[RX_START] = value;
        uart[RX_COUNT] = 1;
    }
    sync_irq();
}

uint32_t dx_uart_read(uint32_t reg, uint32_t commit) {
    uint32_t result;
    switch (reg & 7) {
    case 0:
        if (uart[LCR] & 128) return uart[DIVISOR] & 255;
        result = uart[RX_COUNT] ? uart[RX_START] : 0;
        if (commit && uart[RX_COUNT]) {
            --uart[RX_COUNT];
            for (unsigned i = 0; i < uart[RX_COUNT]; i++) uart[RX_START + i] = uart[RX_START + i + 1];
            sync_irq();
        }
        return result;
    case 1: return (uart[LCR] & 128) ? uart[DIVISOR] >> 8 : uart[IER];
    case 2:
        result = pending();
        if (commit && result == 2) {
            uart[THRE] = 0;
            sync_irq();
        }
        return result | ((uart[FCR] & 1) ? 192 : 0);
    case 3: return uart[LCR];
    case 4: return uart[MCR];
    case 5:
        result = 96 | (uart[RX_COUNT] != 0) | (uart[OVERRUN] << 1);
        if (commit) {
            uart[OVERRUN] = 0;
            sync_irq();
        }
        return result;
    case 6:
        if (!(uart[MCR] & 16)) return 176;
        return ((uart[MCR] & 1) << 5) | ((uart[MCR] & 2) << 3) | ((uart[MCR] & 12) << 4);
    default: return uart[SCR];
    }
}

/* A nonnegative return is the byte driven to the host serial sink. */
int32_t dx_uart_write(uint32_t reg, uint32_t value) {
    value &= 255;
    switch (reg & 7) {
    case 0:
        if (uart[LCR] & 128) uart[DIVISOR] = (uart[DIVISOR] & 65280) | value;
        else {
            if (uart[MCR] & 16) dx_uart_rx(value);
            uart[THRE] = 1;
            sync_irq();
            if (!(uart[MCR] & 16)) return (int32_t)value;
        }
        break;
    case 1:
        if (uart[LCR] & 128) uart[DIVISOR] = (uart[DIVISOR] & 255) | (value << 8);
        else {
            if ((value & 2) && !(uart[IER] & 2)) uart[THRE] = 1;
            uart[IER] = value & 15;
            sync_irq();
        }
        break;
    case 2:
        uart[FCR] = value;
        if (value & 2) uart[RX_COUNT] = 0;
        sync_irq();
        break;
    case 3: uart[LCR] = value; break;
    case 4: uart[MCR] = value & 31; break;
    case 7: uart[SCR] = value; break;
    }
    return -1;
}

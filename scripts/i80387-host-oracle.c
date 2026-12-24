/* Run ESC instructions on the x87 unit of the host.
 *
 * Input records of 108 bytes: FRSTOR image fields (control, status, tag, then
 * eight 80-bit registers in stack order), two opcode bytes, 10 operand bytes
 * and 10 padding bytes. Output records of 96 bytes: control, status, tag, the
 * registers and the 10 operand bytes. The operand is addressed by RDI.
 */
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>

struct image { uint32_t control, status, tag, pointer[4]; uint8_t registers[80]; } __attribute__((packed));

int main(void) {
    uint8_t in[108], out[96], operand[16];
    struct image image;
    uint8_t *code = mmap(0, 4096, PROT_READ | PROT_WRITE | PROT_EXEC, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    if (code == MAP_FAILED) return 1;
    while (fread(in, sizeof in, 1, stdin) == 1) {
        memset(&image, 0, sizeof image);
        image.control = in[0] | in[1] << 8;
        image.status = in[2] | in[3] << 8;
        image.tag = in[4] | in[5] << 8;
        memcpy(image.registers, in + 6, 80);
        memcpy(operand, in + 88, 10);
        /* FRSTOR [RSI]; the instruction; FNSAVE [RSI]; RET */
        const uint8_t program[] = {0xdd, 0x26, in[86], in[87], 0xdd, 0x36, 0xc3};
        memcpy(code, program, sizeof program);
        __asm__ volatile("call *%0" : : "r"(code), "S"(&image), "D"(operand) : "memory", "cc");
        memcpy(out, &image.control, 2);
        memcpy(out + 2, &image.status, 2);
        memcpy(out + 4, &image.tag, 2);
        memcpy(out + 6, image.registers, 80);
        memcpy(out + 86, operand, 10);
        fwrite(out, sizeof out, 1, stdout);
    }
    return 0;
}

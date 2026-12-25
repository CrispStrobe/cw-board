/* Counter 0 of the wired 8254, in its admitted binary modes 0, 2 and 3. */
#include <stdint.h>

enum { MODE, RW, RELOAD, CURRENT, OUT, ARMED, RW_PHASE, LATCHED,
       NULL_COUNT, GATE, STATE_WORDS };
static uint32_t counter[STATE_WORDS];
#define NO_LATCH UINT32_MAX

uint32_t dx_pit_version(void) { return 1; }
uint32_t dx_pit_state_ptr(void) { return (uint32_t)(uintptr_t)counter; }

void dx_pit_reset(void) {
    for(unsigned i=0;i<STATE_WORDS;i++)counter[i]=0;
    counter[LATCHED]=NO_LATCH;
    counter[NULL_COUNT]=1;
    counter[GATE]=1;
}

static uint32_t full_count(void) {
    return counter[RELOAD]?counter[RELOAD]:65536;
}

/* In mode 3 an odd count makes the high half one clock longer. */
static uint32_t half_count(void) {
    return counter[OUT]?full_count():full_count()&~1u;
}

void dx_pit_gate(uint32_t level) {
    if(level==counter[GATE])return;
    counter[GATE]=level;
    if(counter[MODE]==2||counter[MODE]==3) {
        if(level)counter[CURRENT]=full_count();
        else counter[OUT]=1;
    }
}

void dx_pit_tick(void) {
    if(counter[NULL_COUNT]||!counter[GATE])return;
    switch(counter[MODE]){
    case 0:
        if(counter[CURRENT]&&!--counter[CURRENT])counter[OUT]=1;
        break;
    case 2:
        if(!counter[OUT]){
            counter[CURRENT]=full_count();
            counter[OUT]=1;
        }else if(counter[CURRENT]>0&&--counter[CURRENT]<=1)counter[OUT]=0;
        break;
    case 3:
        if(counter[CURRENT]>2)counter[CURRENT]-=2;
        else {
            counter[OUT]^=1;
            counter[CURRENT]=half_count();
        }
        break;
    }
}

uint32_t dx_pit_read(uint32_t commit) {
    const uint32_t count=counter[LATCHED]==NO_LATCH?counter[CURRENT]:counter[LATCHED];
    const uint32_t rw=counter[RW], upper=rw==2||(rw==3&&counter[RW_PHASE]);
    if(commit){
        if(rw==1||upper)counter[LATCHED]=NO_LATCH;
        if(rw==3)counter[RW_PHASE]^=1;
    }
    return upper?(count>>8)&255:count&255;
}

void dx_pit_write(uint32_t reg,uint32_t value) {
    value &= 255;
    if(reg==3){
        uint32_t rw=(value>>4)&3;
        if(!rw){
            if(counter[LATCHED]==NO_LATCH)counter[LATCHED]=counter[CURRENT]&65535;
            return;
        }
        counter[RW]=rw;
        counter[MODE]=(value>>1)&7;
        counter[RW_PHASE]=0;
        counter[ARMED]=0;
        counter[NULL_COUNT]=1;
        counter[OUT]=counter[MODE]!=0;
        return;
    }
    if(counter[RW]==1) {
        counter[RELOAD]=value;
        counter[ARMED]=1;
    }else if(counter[RW]==2){
        counter[RELOAD]=value<<8;
        counter[ARMED]=1;
    }else if(counter[RW]==3){
        if(counter[RW_PHASE]) {
            counter[RELOAD]=(counter[RELOAD]&255)|(value<<8);
            counter[ARMED]=1;
            counter[RW_PHASE]=0;
        }else{
            counter[RELOAD]=(counter[RELOAD]&65280)|value;
            counter[RW_PHASE]=1;
            /* Half a count loads nothing, but it stops mode 0. */
            if(!counter[MODE]){
                counter[NULL_COUNT]=1;
                counter[OUT]=0;
            }
            return;
        }
    }
    if(counter[ARMED]){
        counter[CURRENT]=counter[MODE]==3?half_count():full_count();
        counter[NULL_COUNT]=0;
        if(!counter[MODE])counter[OUT]=0;
    }
}

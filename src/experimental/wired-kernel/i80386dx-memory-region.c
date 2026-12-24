/* The bus, physical nets, memory banks and admitted peripherals share this instance. */
#include <stdint.h>

extern uint32_t dx_bus_drives_ptr(void), dx_bus_receipt_ptr(void);
extern void dx_bus_initialize(uint32_t);
extern uint32_t dx_bus_submit(uint32_t,uint32_t,uint32_t,uint32_t,uint32_t);
extern uint32_t dx_bus_begin(uint32_t,uint32_t);
extern uint32_t dx_bus_end(uint32_t,uint32_t,uint32_t,uint32_t);
extern uint32_t dx_bus_end_inputs(uint32_t,uint32_t);
extern uint32_t dx_bus_second_beat(void), dx_bus_available(void);
extern uint32_t settle_memory_circuit_region(const uint32_t*,uint32_t,uint32_t*);
extern uint32_t settle_owned_context(const uint32_t*);
extern uint32_t write_owned_driver_tagged(const uint32_t*,uint32_t,uint32_t,uint32_t);

extern void dx_uart_reset(void), dx_uart_rx(uint32_t);
extern uint32_t dx_uart_read(uint32_t,uint32_t);
extern int32_t dx_uart_write(uint32_t,uint32_t);
extern void dx_pit_reset(void), dx_pit_gate(uint32_t), dx_pit_tick(void);
extern void dx_pit_write(uint32_t,uint32_t);
extern uint32_t dx_pit_read(uint32_t), dx_pit_state_ptr(void);

enum {
    RESET_DRIVER = 72, READY_DRIVER, WE_DRIVER,
    RESET_NET, READY_NET, BS16_NET, ADS_NET, WRITE_NET, SRAM_NET, DATA_NET,
    UART_DATA_DRIVER = DATA_NET + 32, UART_ADDRESS_NET = UART_DATA_DRIVER + 32,
    UART_ENABLE_NET = UART_ADDRESS_NET + 30, UART_MEMORY_NET = UART_ENABLE_NET + 4,
    UART_WRITE_NET, UART_DATA_NET,
    PIT_DATA_DRIVER = UART_DATA_NET + 32, PIT_ADDRESS_NET = PIT_DATA_DRIVER + 32,
    PIT_ENABLE_NET = PIT_ADDRESS_NET + 30, PIT_MEMORY_NET = PIT_ENABLE_NET + 4,
    PIT_WRITE_NET, PIT_DATA_NET,
    PIT_CLOCK_DRIVER = PIT_DATA_NET + 32, PIT_OUT_DRIVER, PIT_RESET_NET,
    PIT_CLOCK_NET, PIT_GATE_NET, PIT_PROBE_NET
};
enum { COM1_BASE = 0x3f8, PIT_BASE = 0x40, IO_READ = 4, IO_WRITE = 5 };
enum { REGION_UART = 1, REGION_PIT = 2, PIT_CURRENT_OUT = 4 };
enum { DRIVE_EXTERNAL = 1, DRIVE_BUS = 2 };
enum { REGION_MAP = 1, REGION_NET, REGION_BANK, REGION_PIN, REGION_BUS, REGION_READY, REGION_SELECT, REGION_PIT_PORT, REGION_PIT_MODE };
enum { NEED_SIZE = 4, NEED_DATA = 8 };
static const uint32_t *context, *pins;
static uint32_t bus_phase, faulted, submitted, devices, io_driving;
static uint32_t pit_phase, pit_clock, pit_probe;
static struct { uint32_t kind, address, width, value; } queued;
static uint32_t cpu_driven, prior_address, prior_address_release, prior_data, prior_data_release;
static uint32_t prior_control, prior_control_release;
/* Phases, receipt, error, failing slot, TX byte plus one, count and
 * packed order of PIT probe transitions. */
static uint32_t result[7];

uint32_t dx_region_version(void) { return 3; }
uint32_t dx_region_result_ptr(void) { return (uint32_t)(uintptr_t)result; }

uint32_t dx_region_initialize(const uint32_t *c,const uint32_t *pin_map,uint32_t hardware) {
    const uint32_t count = hardware&REGION_PIT ? PIT_PROBE_NET+1 :
        hardware&REGION_UART ? PIT_DATA_DRIVER : UART_DATA_DRIVER;
    for(uint32_t i=0;i<count;i++) {
        if(!(hardware&REGION_UART)&&i>=UART_DATA_DRIVER&&i<PIT_DATA_DRIVER)continue;
        const uint32_t driver=i<RESET_NET||(i>=UART_DATA_DRIVER&&i<UART_ADDRESS_NET)||
            (i>=PIT_DATA_DRIVER&&i<PIT_ADDRESS_NET)||i==PIT_CLOCK_DRIVER||i==PIT_OUT_DRIVER;
        if(pin_map[i]>=(driver?c[1]:c[0]))return REGION_MAP;
    }
    devices=hardware;
    io_driving=0;
    pit_phase=pit_clock=pit_probe=0;
    cpu_driven=0;
    context=c;
    pins=pin_map;
    bus_phase=0;
    submitted=0;
    queued.kind=0;
    faulted=0;
    dx_bus_initialize(0);
    return 0;
}

static uint32_t fail(uint32_t category,uint32_t slot) {
    result[2]=category;
    result[3]=slot;
    faulted=1;
    return category;
}

static uint32_t drive(uint32_t slot,uint32_t value,uint32_t producer) {
    return write_owned_driver_tagged(context,pins[slot],value,producer);
}

static uint32_t pin_value(uint32_t slot) {
    const uint8_t *levels=(const uint8_t*)(uintptr_t)context[10];
    return levels[pins[slot]];
}

static uint32_t settle_nets(void) {
    const uint32_t code=settle_owned_context(context);
    return code&0x80000000u?fail(REGION_NET,code&0x7fffffffu):0;
}

static uint32_t settle_banks(void) {
    uint32_t fault[4];
    const uint32_t code=settle_memory_circuit_region(context,8,fault);
    return code?fail(REGION_BANK,fault[1]):0;
}

static uint32_t drive_cpu_group(uint32_t first,uint32_t mask,uint32_t word,uint32_t release,
                                uint32_t *prior_word,uint32_t *prior_release) {
    uint32_t changed = mask;
    if(cpu_driven)changed &= ((word^*prior_word)&~(release|*prior_release))|(release^*prior_release);
    while(changed) {
        const uint32_t i=(uint32_t)__builtin_ctz(changed);
        if(drive(first+i,release&(1u<<i)?3:(word>>i)&1,DRIVE_BUS))return fail(REGION_MAP,first+i);
        changed &= changed-1;
    }
    *prior_word=word;
    *prior_release=release;
    return 0;
}

static uint32_t drive_io_data(uint32_t first,uint32_t word,uint32_t release) {
    for(uint32_t i=0;i<32;i++)
        if(drive(first+i,release?3:(word>>i)&1,DRIVE_BUS))
            return fail(REGION_MAP,first+i);
    io_driving=release?0:first;
    return 0;
}

/* Return a register only when the peripheral pins decode this port. */
static uint32_t io_select(uint32_t base,uint32_t size,uint32_t first,uint32_t *reg,uint32_t *lane) {
    *reg=size;
    const uint32_t memory=pin_value(first+34);
    if(memory==1)return 0;
    if(memory>1)return fail(REGION_PIN,first+34);
    uint32_t address=0;
    for(uint32_t i=0;i<30;i++){
        const uint32_t level=pin_value(first+i);
        if(level>1)return fail(REGION_PIN,first+i);
        address|=level<<(i+2);
    }
    if(address<base||address>=base+size)return 0;
    uint32_t active=0;
    for(uint32_t i=0;i<4;i++){
        const uint32_t level=pin_value(first+30+i);
        if(level>1)return fail(REGION_PIN,first+30+i);
        if(!level){active|=1u<<i; *lane=i;}
    }
    if(active==1u<<*lane)*reg=address-base+*lane;
    return 0;
}

static uint32_t publish_pit_output(uint32_t observe) {
    const uint32_t *state=(const uint32_t*)(uintptr_t)dx_pit_state_ptr();
    if(drive(PIT_OUT_DRIVER,state[PIT_CURRENT_OUT],DRIVE_EXTERNAL))return fail(REGION_MAP,PIT_OUT_DRIVER);
    uint32_t error=settle_nets();
    if(error)return error;
    const uint32_t level=pin_value(PIT_PROBE_NET);
    if(level>1)return fail(REGION_PIN,PIT_PROBE_NET);
    if(observe&&level!=pit_probe)result[6]|=level<<result[5]++;
    pit_probe=level;
    return 0;
}

static uint32_t clock_pit(uint32_t observe) {
    const uint32_t reset=pin_value(PIT_RESET_NET);
    if(reset>1)return fail(REGION_PIN,PIT_RESET_NET);
    pit_phase=reset?0:(pit_phase+1)&7;
    if(drive(PIT_CLOCK_DRIVER,pit_phase>>2,DRIVE_EXTERNAL))return fail(REGION_MAP,PIT_CLOCK_DRIVER);
    const uint32_t error=settle_nets();
    if(error)return error;
    const uint32_t clock=pin_value(PIT_CLOCK_NET);
    if(clock>1)return fail(REGION_PIN,PIT_CLOCK_NET);
    if(reset)dx_pit_reset();
    else {
        const uint32_t gate=pin_value(PIT_GATE_NET);
        if(gate>1)return fail(REGION_PIN,PIT_GATE_NET);
        dx_pit_gate(gate);
        if(pit_clock&&!clock)dx_pit_tick();
    }
    pit_clock=clock;
    return publish_pit_output(observe);
}

static uint32_t clock_phase(uint32_t reset,uint32_t hold_ready) {
    if(drive(RESET_DRIVER,reset,DRIVE_EXTERNAL)||
       drive(READY_DRIVER,1,DRIVE_EXTERNAL)||drive(WE_DRIVER,1,DRIVE_EXTERNAL))
        return fail(REGION_MAP,RESET_DRIVER);
    if(io_driving&&drive_io_data(io_driving,0,1))return result[2];
    uint32_t err=settle_nets();
    if(err)return err;
    const uint32_t reset_pin=pin_value(RESET_NET);
    if(reset_pin>1||reset_pin!=reset)return fail(REGION_PIN,RESET_NET);
    if((devices&REGION_PIT)&&(err=clock_pit(!reset)))return err;
    if(queued.kind&&dx_bus_available()){
        if(dx_bus_submit(queued.kind,queued.address,queued.width,queued.value,0))return fail(REGION_BUS,0);
        queued.kind=0;
    }
    if(dx_bus_begin(reset_pin,0))return fail(REGION_BUS,0);
    const uint32_t *d=(const uint32_t*)(uintptr_t)dx_bus_drives_ptr();
    if(drive_cpu_group(0,0x3fffffffu,d[1],d[0]&1?0:0x3fffffffu,&prior_address,&prior_address_release)||
       drive_cpu_group(30,0xffffffffu,d[2],d[0]&2?0:0xffffffffu,&prior_data,&prior_data_release)||
       drive_cpu_group(62,0x3ffu,d[3],d[4],&prior_control,&prior_control_release))return result[2];
    cpu_driven=1;
    if((err=settle_nets()))return err;

    const uint32_t write=pin_value(WRITE_NET);
    if(write>1)return fail(REGION_PIN,WRITE_NET);
    uint32_t ram=0;
    if(write) {
        ram=pin_value(SRAM_NET);
        if(ram>1)return fail(REGION_PIN,SRAM_NET);
    }
    if(reset_pin)bus_phase=0;
    else if(bus_phase)bus_phase++;
    else {
        const uint32_t ads=pin_value(ADS_NET);
        if(ads>1)return fail(REGION_PIN,ADS_NET);
        if(!ads)bus_phase=1;
    }
    const uint32_t accept=!hold_ready&&bus_phase>=4&&!(bus_phase&1);
    if(drive(READY_DRIVER,!accept,DRIVE_EXTERNAL))return fail(REGION_MAP,READY_DRIVER);
    if((err=settle_banks()))return err;
    const uint32_t ready=pin_value(READY_NET);
    if(ready>1)return fail(REGION_PIN,READY_NET);
    if(ready==accept)return fail(REGION_READY,READY_NET);
    if(accept&&pin_value(BS16_NET)!=1)return fail(REGION_PIN,BS16_NET);
    uint32_t reg=0,lane=0,byte=0,device=0;
    if(accept&&devices){
        if(devices&REGION_UART){
            if((err=io_select(COM1_BASE,8,UART_ADDRESS_NET,&reg,&lane)))return err;
            if(reg<8)device=REGION_UART;
        }
        if(devices&REGION_PIT){
            uint32_t pit_reg=4,pit_lane=0;
            if((err=io_select(PIT_BASE,4,PIT_ADDRESS_NET,&pit_reg,&pit_lane)))return err;
            if(pit_reg<4){
                if(device)return fail(REGION_SELECT,PIT_ADDRESS_NET);
                reg=pit_reg;
                lane=pit_lane;
                device=REGION_PIT;
            }
        }
        if(device){
            if(ram)return fail(REGION_SELECT,SRAM_NET);
            const uint32_t write_net=device==REGION_UART?UART_WRITE_NET:PIT_WRITE_NET;
            const uint32_t data_net=device==REGION_UART?UART_DATA_NET:PIT_DATA_NET;
            const uint32_t data_driver=device==REGION_UART?UART_DATA_DRIVER:PIT_DATA_DRIVER;
            if(pin_value(write_net)!=write)return fail(REGION_PIN,write_net);
            if(device==REGION_PIT&&reg!=0&&(reg!=3||!write))return fail(REGION_PIT_PORT,reg);
            if(write){
                for(uint32_t i=0;i<8;i++){
                    const uint32_t slot=data_net+lane*8+i, level=pin_value(slot);
                    if(level>1)return fail(REGION_PIN,slot);
                    byte|=level<<i;
                }
                if(device==REGION_PIT&&reg==3){
                    if(byte&0xc0)return fail(REGION_PIT_PORT,reg);
                    const uint32_t mode=(byte>>1)&7;
                    if((byte&0x30)&&((byte&1)||(mode!=0&&mode!=2&&mode!=3)))
                        return fail(REGION_PIT_MODE,mode);
                }
            }else{
                const uint32_t value=device==REGION_UART?dx_uart_read(reg,0):dx_pit_read(0);
                if((err=drive_io_data(data_driver,value<<(lane*8),0)))return err;
                if((err=settle_nets()))return err;
            }
        }
    }
    if(accept&&write&&!device){
        if(!ram)return fail(REGION_SELECT,SRAM_NET);
        if(drive(WE_DRIVER,0,DRIVE_EXTERNAL))return fail(REGION_MAP,WE_DRIVER);
        if((err=settle_banks()))return err;
        if(drive(WE_DRIVER,1,DRIVE_EXTERNAL))return fail(REGION_MAP,WE_DRIVER);
        if((err=settle_banks()))return err;
    }

    const uint32_t sampled=dx_bus_end_inputs(reset_pin,ready);
    uint32_t narrow=0,word=0;
    if(sampled&NEED_SIZE){
        const uint32_t bs16=pin_value(BS16_NET);
        if(bs16>1)return fail(REGION_PIN,BS16_NET);
        narrow=!bs16;
        if(dx_bus_second_beat()&&!narrow)return fail(REGION_BUS,4);
    }
    if(sampled&NEED_DATA)for(uint32_t i=0;i<32;i++){
        const uint32_t level=pin_value(DATA_NET+i);
        if(level>1)return fail(REGION_PIN,DATA_NET+i);
        word|=level<<i;
    }
    const uint32_t closed=dx_bus_end(reset_pin,ready,narrow,word);
    if(closed>1)return fail(REGION_BUS,closed);
    if((closed==1)!=accept)return fail(REGION_READY,READY_NET);
    if(accept){
        if(device==REGION_UART){
            if(write)result[4]=(uint32_t)(dx_uart_write(reg,byte)+1);
            else dx_uart_read(reg,1);
        }else if(device==REGION_PIT){
            if(write){
                dx_pit_write(reg,byte);
                if((err=publish_pit_output(1)))return err;
            }else dx_pit_read(1);
        }
        bus_phase=0;
        submitted=0;
        result[1]=1;
    }
    result[0]++;
    return 0;
}

uint32_t dx_region_reset(void) {
    for(uint32_t i=0;i<7;i++)result[i]=0;
    if(!context)return fail(REGION_MAP,0);
    faulted=submitted=queued.kind=0;
    dx_bus_initialize(0);
    if(devices&REGION_UART)dx_uart_reset();
    if(clock_phase(1,0)||clock_phase(0,0)||clock_phase(0,0))return result[2];
    return 0;
}

uint32_t dx_region_submit(uint32_t kind,uint32_t address,uint32_t width,uint32_t value) {
    if(!context||faulted||submitted||kind<1||kind>(devices?IO_WRITE:3))return REGION_BUS;
    if(kind>=IO_READ){
        const uint32_t com=(devices&REGION_UART)&&address>=COM1_BASE&&address<COM1_BASE+8;
        const uint32_t pit=(devices&REGION_PIT)&&(address==PIT_BASE||(kind==IO_WRITE&&address==PIT_BASE+3));
        if(width!=1||(!com&&!pit))return REGION_SELECT;
    }
    if(dx_bus_available()){
        if(dx_bus_submit(kind,address,width,value,0))return REGION_BUS;
    }else{
        queued.kind=kind;
        queued.address=address;
        queued.width=width;
        queued.value=value;
    }
    submitted=1;
    return 0;
}

uint32_t dx_region_run(uint32_t budget,uint32_t hold_ready) {
    for(uint32_t i=0;i<7;i++)result[i]=0;
    if(!context||faulted||!submitted||!budget||budget>8192)return fail(REGION_BUS,0);
    for(uint32_t i=0;i<budget&&!result[1]&&!result[5];i++)if(clock_phase(0,hold_ready))return result[2];
    return 0;
}

/* Start a transfer and step the physical region across one host boundary. */
uint32_t dx_region_submit_run(uint32_t kind, uint32_t address, uint32_t width,
                              uint32_t value, uint32_t budget, uint32_t hold_ready) {
    if(!budget||budget>8192)return REGION_BUS;
    const uint32_t error=dx_region_submit(kind,address,width,value);
    return error?error:dx_region_run(budget,hold_ready);
}

uint32_t dx_region_idle(uint32_t budget) {
    for(uint32_t i=0;i<7;i++)result[i]=0;
    if(!context||faulted||submitted||!budget||budget>8192)return fail(REGION_BUS,0);
    for(uint32_t i=0;i<budget&&!result[5];i++)if(clock_phase(0,0))return result[2];
    return 0;
}

/* Hosts pack independent commands. TX is an external event fence: commands
 * beyond it remain in host ownership until the caller submits them again. */
enum { COMMAND_LIMIT = 1024, COMMAND_WORDS = 4, RECEIPT_WORDS = 6 };
static uint32_t commands[COMMAND_LIMIT * COMMAND_WORDS];
static uint32_t receipts[COMMAND_LIMIT * RECEIPT_WORDS];
static uint32_t batch[2]; /* completed commands, physical phases */

uint32_t dx_region_commands_ptr(void) { return (uint32_t)(uintptr_t)commands; }
uint32_t dx_region_receipts_ptr(void) { return (uint32_t)(uintptr_t)receipts; }
uint32_t dx_region_batch_ptr(void) { return (uint32_t)(uintptr_t)batch; }

uint32_t dx_region_run_batch(uint32_t count) {
    batch[0]=batch[1]=0;
    if(!context||faulted||submitted||!count||count>COMMAND_LIMIT)return REGION_BUS;
    const uint32_t *receipt=(const uint32_t*)(uintptr_t)dx_bus_receipt_ptr();
    for(uint32_t i=0;i<count;i++){
        const uint32_t *command=&commands[i*COMMAND_WORDS];
        uint32_t error=dx_region_submit(command[0],command[1],command[2],command[3]);
        if(error)return error;
        error=dx_region_run(5,0);
        batch[1]+=result[0];
        if(error)return error;
        if(!result[1]){
            if(result[5])break;
            return fail(REGION_READY,READY_NET);
        }
        for(uint32_t j=0;j<RECEIPT_WORDS;j++)receipts[i*RECEIPT_WORDS+j]=receipt[j];
        batch[0]++;
        if(result[4]||result[5])break;
    }
    return 0;
}

/* Fetch bytes whose count the interpreter has already decoded. The batch
 * still executes one physical code-read transaction for each byte. */
uint32_t dx_region_fetch_code(uint32_t address, uint32_t count) {
    if(count<2||count>15||address>UINT32_MAX-(count-1))return REGION_BUS;
    for(uint32_t i=0;i<count;i++){
        uint32_t *command=&commands[i*COMMAND_WORDS];
        command[0]=1; /* code-read */
        command[1]=address+i;
        command[2]=1;
        command[3]=0;
    }
    return dx_region_run_batch(count);
}
